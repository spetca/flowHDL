from flask import Blueprint, request, jsonify
import logging
import importlib.util
import tempfile
import os
import re
import uuid
import hashlib
import json
import io
from app.services.simulator_manager import SimulatorManager
from app.services.hdl_generator import generate_amaranth
from app.services.hdl_generator.graph_utils import has_sequential_blocks, build_signal_info_map
from app.services.ir_schema import IRValidationError
from app.services.probe_manifest import build_probe_manifest, select_probe_values
from app.services.experiments import prepare_experiment
from app.services.hardware_faults import HardwareFault, check_hardware_faults
from app.services.waveform_timing import CLOCK_PERIOD, CLOCK_PHASE, SETTLE_INTERVAL, annotate_vcd

simulate_bp = Blueprint('simulation', __name__)
logger = logging.getLogger(__name__)
sim_manager = SimulatorManager()


def _merge_sim_signals(dut):
    """Merge recursively elaborated child observation and state tables."""
    for prefix, child in getattr(dut, '_sub_sigs', []):
        _merge_sim_signals(child)
        for key, signal in child._sigs.items():
            dut._sigs[prefix + key] = signal
        for key, signal in child._state_sigs.items():
            dut._state_sigs[prefix + key] = signal
        for key, memory in getattr(child, '_memories', {}).items():
            dut._memories[prefix + key] = memory


def _ir_validation_response(error: IRValidationError):
    return jsonify({
        "success": False,
        "error": str(error),
        "diagnostics": [item.as_dict() for item in error.diagnostics],
    }), 422


def _interpret_signals(signals: dict, module_config: dict) -> dict:
    """
    For each fixed-point signal, compute the real-world Q float value.
    Returns {signal_name: [q_float, ...]} — only for fixed-point ports.
    The raw integer recordings remain in `signals` unchanged.
    """
    nodes = module_config.get("graph", {}).get("nodes", [])
    edges = module_config.get("graph", {}).get("edges", [])
    port_info = build_signal_info_map(nodes, edges)

    interpreted = {}
    for sig_name, values in signals.items():
        port = port_info.get(sig_name)
        if not port:
            continue
        if port.get("dataType") == "fixed":
            frac = port.get("fractionBits", 0)
            if frac > 0:
                scale = 2 ** frac
                interpreted[sig_name] = [v / scale for v in values]
    return interpreted


def _load_amaranth_class(source: str, tag: str = "_flow_sim"):
    """Generate, write, load, and return the top-level Elaboratable class from source."""
    from amaranth import Elaboratable
    # Amaranth's simulator caches compiled designs by class name. Reusing the
    # same class name across multiple sim runs causes stale cache hits.
    # Only rename the LAST (top-level) class — submodule classes must keep their
    # original names so the top-level's m.submodules references still resolve.
    unique_name = f"FlowSim_{uuid.uuid4().hex[:8]}"
    matches = list(re.finditer(r'(?m)^class (\w+)\(Elaboratable\):', source))
    if matches:
        last = matches[-1]
        source = source[:last.start()] + f'class {unique_name}(Elaboratable):' + source[last.end():]
    with tempfile.NamedTemporaryFile(mode="w", suffix=".py", delete=False) as f:
        f.write(source)
        tmp = f.name
    try:
        spec = importlib.util.spec_from_file_location(tag, tmp)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return getattr(mod, unique_name)
    finally:
        os.unlink(tmp)


# ---------------------------------------------------------------------------
# Tick-by-tick interactive simulation
# ---------------------------------------------------------------------------
@simulate_bp.route('/amaranth', methods=['POST'])
def simulate_amaranth():
    """
    Advance N clocks, restoring register state from the previous tick.

    Request:
        {
            "module":  <TModuleConfig>,
            "inputs":  {"signal_name": int_value, ...},
            "state":   {"signal_name": int_value, ...},  // registered values from prev tick
            "clocks":  1
        }

    Response:
        {
            "success": true,
            "steps": [
                {"clock": 0, "signals": {"sig": value, ...}},  // pre-edge snapshot
                ...
            ]
        }
    """
    data = request.get_json()
    if not data or "module" not in data:
        return jsonify({"success": False, "error": "Missing 'module' field"}), 400

    module_config = data["module"]
    inputs  = data.get("inputs", {})
    reset_asserted = data.get("reset", False)
    if not isinstance(reset_asserted, bool):
        return jsonify({"success": False, "error": "'reset' must be a boolean"}), 400
    legacy_state = data.get("state", {})
    session_state = data.get("sessionState")
    if session_state is not None:
        if not isinstance(session_state, dict) or session_state.get("format") != "flow-sim-state" or type(session_state.get("version")) is not int or session_state.get("version") not in (1, 2) or not isinstance(session_state.get("values"), dict):
            return jsonify({"success": False, "error": "Invalid flow-sim-state v1/v2 payload"}), 400
        state = session_state["values"]
        if session_state["version"] == 2 and (not isinstance(session_state.get("memories"), dict) or not isinstance(session_state.get("designRevision"), str)):
            return jsonify({"success": False, "error": "RAM state v2 requires memories and designRevision"}), 400
    else:
        state = legacy_state
    requested_probes = data.get("probes")
    if requested_probes is not None and not isinstance(requested_probes, list):
        return jsonify({"success": False, "error": "'probes' must be an array of stable probe IDs"}), 400
    n_clocks = data.get("clocks", 1)
    if isinstance(n_clocks, bool) or not isinstance(n_clocks, int) or not 0 <= n_clocks <= 1000:
        return jsonify({"success": False, "error": "'clocks' must be an integer from 0 to 1000"}), 400

    try:
        source, _, _, _ = generate_amaranth(module_config, simulation_mode=True)
    except IRValidationError as e:
        return _ir_validation_response(e)
    except ValueError as e:
        return jsonify({"success": False, "error": str(e)}), 422

    try:
        cls = _load_amaranth_class(source)
    except Exception as e:
        logger.exception("Failed to load module for tick simulation")
        return jsonify({"success": False, "error": f"Module load failed: {e}"}), 500

    try:
        from amaranth.sim import Simulator

        dut = cls()
        sim = Simulator(dut)

        is_sequential = has_sequential_blocks(module_config["graph"]["nodes"])
        logger.info(f"[tick] inputs={list(inputs.keys())} state_keys={list(state.keys())} clocks={n_clocks} sequential={is_sequential} sigs={list(dut._sigs.keys())}")
        if is_sequential:
            sim.add_clock(CLOCK_PERIOD, phase=CLOCK_PHASE)

        steps = []
        _merge_sim_signals(dut)
        from app.services.memory_session import validate_memory_session, restore_memory_session, capture_memory_session
        memory_session = None
        revision = hashlib.sha256(source.encode("utf-8")).hexdigest()
        has_memories = bool(dut._memories)
        if has_memories or (session_state is not None and session_state.get("version") == 2):
            try:
                if not has_memories:
                    raise ValueError("RAM session no longer matches this design; clear simulation state")
                if session_state is None and legacy_state:
                    raise ValueError("RAM requires versioned memory state, not legacy register-only state")
                validate_memory_session(dut, session_state, revision)
            except ValueError as error:
                return jsonify({"success": False, "error": str(error)}), 422
        if session_state is not None:
            unknown_state = sorted(set(state) - set(dut._state_sigs))
            if unknown_state:
                return jsonify({
                    "success": False,
                    "error": "Session register identities no longer match this design. Clear simulation state and restart.",
                    "unknownStateKeys": unknown_state,
                }), 422
        probe_manifest = build_probe_manifest(module_config)
        known_probe_ids = {entry["id"] for entry in probe_manifest}
        unknown_probes = sorted(set(requested_probes or []) - known_probe_ids)
        if unknown_probes:
            return jsonify({
                "success": False,
                "error": "Unknown stable probe ID",
                "unknownProbes": unknown_probes,
            }), 422

        async def testbench(ctx):
            nonlocal memory_session
            # Amaranth has fully elaborated all submodules by the time the testbench
            # runs — now child._sigs contains internal signals too. Merge them up.
            _merge_sim_signals(dut)

            def set_signals(sig_dict, signal_table):
                for sig_name, value in sig_dict.items():
                    sig = signal_table.get(sig_name)
                    if sig is not None:
                        try:
                            ctx.set(sig, int(value))
                        except Exception:
                            pass

            def snapshot(clock_i, phase):
                return {
                    "clock": clock_i,
                    "phase": phase,
                    "signals": {name: ctx.get(sig) for name, sig in dut._sigs.items()},
                }

            if has_memories:
                restore_memory_session(ctx, dut, session_state)
            else:
                set_signals(state, dut._state_sigs)  # legacy register-only compatibility
            set_signals(inputs, dut._sigs)
            if is_sequential:
                ctx.set(dut.rst, int(reset_asserted))
            # Settle combinatorial logic before recording: ctx.set() updates `next`
            # but ctx.get() reads `curr`; commit() only runs after an await.
            await ctx.delay(SETTLE_INTERVAL)
            steps.append(snapshot(0, "pre_edge"))  # settled before the first requested edge

            for i in range(n_clocks):
                if is_sequential:
                    await ctx.tick()
                    check_hardware_faults(ctx, dut, i + 1)
                else:
                    await ctx.delay(SETTLE_INTERVAL)
                steps.append(snapshot(i + 1, "post_edge"))
            if has_memories:
                memory_session = capture_memory_session(ctx, dut, revision)

        sim.add_testbench(testbench)
        sim.run()
        logger.info(f"[tick] step0 signals={steps[0]['signals'] if steps else 'EMPTY'}")

        # Add Q interpretation to each step's signals
        nodes = module_config.get("graph", {}).get("nodes", [])
        edges_cfg = module_config.get("graph", {}).get("edges", [])
        port_info = build_signal_info_map(nodes, edges_cfg)
        for step in steps:
            step["probeValues"] = select_probe_values(
                step["signals"], probe_manifest, requested_probes
            )
            step_interp = {}
            for sig_name, val in step["signals"].items():
                port = port_info.get(sig_name)
                if port and port.get("dataType") == "fixed":
                    frac = port.get("fractionBits", 0)
                    if frac > 0:
                        step_interp[sig_name] = val / (2 ** frac)
            if step_interp:
                step["interpreted"] = step_interp

        state_values = {}
        if steps:
            # The simulator has completed at the last post-edge sample; read the
            # explicit state signals from that same settled design state.
            final_signals = steps[-1]["signals"]
            state_values = {
                name: final_signals[name]
                for name in dut._state_sigs
                if name in final_signals
            }

        return jsonify({
            "success": True,
            "traceFormatVersion": 1,
            "probeManifestVersion": 1,
            "probeManifest": probe_manifest,
            "sessionState": memory_session or {
                "format": "flow-sim-state",
                "version": 1,
                "values": state_values,
            },
            "steps": steps,
            "sequential": is_sequential,
            "controls": {"reset": reset_asserted},
        }), 200

    except HardwareFault as e:
        return jsonify({"success":False,"error":str(e),"diagnostics":e.diagnostics}), 422
    except Exception as e:
        logger.exception("Tick simulation error")
        return jsonify({"success": False, "error": str(e)}), 500


# ---------------------------------------------------------------------------
# Python testbench — execute user script to generate input vectors
# ---------------------------------------------------------------------------
@simulate_bp.route('/testbench', methods=['POST'])
def run_testbench():
    """
    Execute a Python script that defines an `inputs` dict to generate vectors.

    Request:
        {"script": "import numpy as np\\ninputs = {'x_out': list((np.sin(...)*1000).astype(int))}"}

    Response:
        {"success": true, "inputs": {"signal_name": [v0, v1, ...]}}
    """
    data = request.get_json()
    if not data or "script" not in data:
        return jsonify({"success": False, "error": "Missing 'script' field"}), 400

    script = data["script"]
    try:
        local_ns: dict = {"__builtins__": __builtins__}
        exec(compile(script, "<testbench>", "exec"), local_ns)
        inputs = local_ns.get("inputs")
        if not isinstance(inputs, dict):
            return jsonify({"success": False, "error": "Script must define 'inputs' as a dict"}), 400
        sanitised = {str(k): [int(round(float(v))) for v in vs] for k, vs in inputs.items()}
        # Optional: expected outputs for pass/fail assertion
        expected_raw = local_ns.get("expected")
        expected = None
        if isinstance(expected_raw, dict):
            expected = {str(k): [int(round(float(v))) for v in vs] for k, vs in expected_raw.items()}
        return jsonify({"success": True, "inputs": sanitised, "expected": expected}), 200
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 400


# ---------------------------------------------------------------------------
# Batch simulation — full input vector in one continuous run
# ---------------------------------------------------------------------------
@simulate_bp.route('/batch', methods=['POST'])
def simulate_batch():
    """
    Run a complete input vector through the design in a single simulation.
    No state serialization — the simulator owns register state natively.

    Request:
        {
            "module":  <TModuleConfig>,
            "inputs":  {"signal_name": [v0, v1, v2, ...]},  // per-clock values
            "samplePhase": "post_edge",  // default; Vectors requests pre_edge
        }

    Response:
        {
            "success": true,
            "clocks":  N,
            "signals": {"signal_name": [v0, v1, ...]}       // all signals at each clock
        }
    """
    return _simulate_batch(request.get_json())


def _simulate_batch(data, *, record_names=None):
    """Shared hardware runner; both legacy batch and logical experiments use this."""
    if not data or "module" not in data:
        return jsonify({"success": False, "error": "Missing 'module' field"}), 400

    module_config = data["module"]
    inputs_by_time = data.get("inputs", {})  # {sig_name: [v0, v1, ...]}
    controls = data.get("controls", {})
    if not isinstance(controls, dict):
        return jsonify({"success": False, "error": "'controls' must be an object"}), 400
    reset_by_time = controls.get("reset", [])
    if not isinstance(reset_by_time, list) or any(not isinstance(value, bool) for value in reset_by_time):
        return jsonify({"success": False, "error": "'controls.reset' must be an array of booleans"}), 400
    sample_phase = data.get("samplePhase", "post_edge")
    if sample_phase not in ("pre_edge", "post_edge"):
        return jsonify({"success": False, "error": "Unsupported samplePhase"}), 400
    include_vcd = data.get("vcd", False) is True
    requested_probes = data.get("probes")
    if requested_probes is not None and not isinstance(requested_probes, list):
        return jsonify({"success": False, "error": "'probes' must be an array of stable probe IDs"}), 400

    if not inputs_by_time and "clocks" not in data:
        return jsonify({"success": False, "error": "No input vectors provided"}), 400
    n_clocks = data.get("clocks", max((len(v) for v in inputs_by_time.values()), default=0))
    if type(n_clocks) is not int or not 0 <= n_clocks <= 100000:
        return jsonify({"success": False, "error": "clocks must be an integer from 1 to 100000"}), 400
    if n_clocks == 0:
        return jsonify({"success": False, "error": "Input vectors are empty"}), 400

    try:
        source, _, _, _ = generate_amaranth(module_config, simulation_mode=True)
    except IRValidationError as e:
        return _ir_validation_response(e)
    except ValueError as e:
        return jsonify({"success": False, "error": str(e)}), 422

    try:
        cls = _load_amaranth_class(source, "_flow_sim_batch")
    except Exception as e:
        logger.exception("Failed to load module for batch simulation")
        return jsonify({"success": False, "error": f"Module load failed: {e}"}), 500

    try:
        from amaranth.sim import Simulator

        dut = cls()
        sim = Simulator(dut)
        _merge_sim_signals(dut)

        is_sequential = has_sequential_blocks(module_config["graph"]["nodes"])
        logger.info(f"[batch] inputs={list(inputs_by_time.keys())} n_clocks={n_clocks} sequential={is_sequential} sigs={list(dut._sigs.keys())}")
        if is_sequential:
            sim.add_clock(CLOCK_PERIOD, phase=CLOCK_PHASE)

        recordings: dict[str, list] = {}
        probe_manifest = build_probe_manifest(module_config)
        recorded = dut._sigs
        if record_names is not None:
            recorded = {k: sig for k, sig in recorded.items() if k in record_names}
            probe_manifest = [p for p in probe_manifest if p["runtimeName"] in record_names]
        known_probe_ids = {entry["id"] for entry in probe_manifest}
        unknown_probes = sorted(set(requested_probes or []) - known_probe_ids)
        if unknown_probes:
            return jsonify({
                "success": False,
                "error": "Unknown stable probe ID",
                "unknownProbes": unknown_probes,
            }), 422

        async def testbench(ctx):
            for i in range(n_clocks):
                # Drive inputs for this clock
                for sig_name, values in inputs_by_time.items():
                    sig = dut._sigs.get(sig_name)
                    if sig is not None and i < len(values):
                        try:
                            ctx.set(sig, int(values[i]))
                        except Exception:
                            pass
                if is_sequential:
                    ctx.set(dut.rst, int(reset_by_time[i]) if i < len(reset_by_time) else 0)

                # Vectors sample at the start of the period, before the active
                # edge. Keep the original post-edge contract for other clients.
                if not is_sequential:
                    await ctx.delay(SETTLE_INTERVAL)
                elif sample_phase == "pre_edge":
                    await ctx.delay(CLOCK_PERIOD - CLOCK_PHASE + SETTLE_INTERVAL if i else SETTLE_INTERVAL)
                else:
                    await ctx.tick()
                    check_hardware_faults(ctx, dut, i + 1)

                for name, sig in recorded.items():
                    if name not in recordings:
                        recordings[name] = []
                    recordings[name].append(ctx.get(sig))

                if is_sequential and sample_phase == "pre_edge":
                    await ctx.tick()
                    check_hardware_faults(ctx, dut, i + 1)

        sim.add_testbench(testbench)
        vcd_content = None
        if include_vcd:
            with tempfile.NamedTemporaryFile(suffix=".vcd", delete=False) as vcd_file:
                vcd_path = vcd_file.name
            try:
                with sim.write_vcd(vcd_path, traces=list(dut._sigs.values())):
                    sim.run()
                with open(vcd_path, encoding="utf-8") as vcd_file:
                    vcd_content = annotate_vcd(vcd_file.read(), is_sequential, n_clocks, sample_phase)
            finally:
                os.unlink(vcd_path)
        else:
            sim.run()
        logger.info(f"[batch] recordings clock0={dict(list(recordings.items())[:5]) if recordings else 'EMPTY'}")
        interpreted = _interpret_signals(recordings, module_config)
        probe_values = select_probe_values(recordings, probe_manifest, requested_probes)
        return jsonify({
            "success": True,
            "traceFormatVersion": 1,
            "samplePhase": sample_phase,
            "probeManifestVersion": 1,
            "probeManifest": probe_manifest,
            "probeValues": probe_values,
            **({"vcd": {"format": "vcd", "content": vcd_content}} if vcd_content is not None else {}),
            "clocks": n_clocks,
            "signals": recordings,
            "interpreted": interpreted,
            "sequential": is_sequential,
            "controls": {"reset": [bool(reset_by_time[i]) if i < len(reset_by_time) else False for i in range(n_clocks)]},
        }), 200

    except HardwareFault as e:
        return jsonify({"success":False,"error":str(e),"diagnostics":e.diagnostics}), 422
    except Exception as e:
        logger.exception("Batch simulation error")
        return jsonify({"success": False, "error": str(e)}), 500


# ---------------------------------------------------------------------------
@simulate_bp.route('/experiment', methods=['POST'])
def simulate_experiment():
    """Version-one logical array protocol; exact samples are decimal strings on the wire."""
    return run_experiment(request.get_json(silent=True))


def run_experiment(payload):
    """Shared logical operation for HTTP clients and the isolated script worker."""
    try:
        batch, channels = prepare_experiment(payload)
    except IRValidationError as error:
        return _ir_validation_response(error)
    except (ValueError, TypeError, KeyError) as error:
        return jsonify({"success": False, "error": str(error)}), 422
    names = None
    if payload.get("capture") == "ports":
        names = {pin["name"] for ch in channels for pin in ch["physical"]}
    response, status = _simulate_batch(batch, record_names=names)
    if status != 200:
        return response, status
    result = response.get_json()
    # Never route exact hardware values through a browser's floating-point parser.
    result["signals"] = {name: [str(value) for value in values] for name, values in result["signals"].items()}
    result["probeValues"] = {name: [str(value) for value in values] for name, values in result["probeValues"].items()}
    result.pop("interpreted", None)
    result.update(experimentFormatVersion=1, integerEncoding="decimal-string", channels=channels, start="fresh")
    result["designRevision"] = "sha256:" + hashlib.sha256(
        json.dumps(batch["module"], sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    return jsonify(result), 200


# Run test — exec script, batch simulate, call verify() — single round-trip
# ---------------------------------------------------------------------------
@simulate_bp.route('/run_test', methods=['POST'])
def run_test():
    """
    Execute a full testbench in one call:
      1. Exec the Python script to get `inputs` dict
      2. Run batch simulation with those inputs against the provided module config
      3. Call `verify(signals)` if defined — pass if no exception, fail on AssertionError
         verify() may return a dict of metadata (SNR, latency, etc.) that is forwarded to the client

    Request:
        {
            "script": "...",        # Python script defining inputs + optional verify()
            "module": <TModuleConfig>
        }

    Response:
        {
            "success": true,
            "pass": true,
            "clocks": N,
            "signals": {...},
            "metadata": {...},       # whatever verify() returned (or null)
            "error": null
        }
    """
    import traceback

    return run_legacy_test(request.get_json())


def run_legacy_test(data):
    """Compatibility adapter for saved inputs/verify scripts."""
    import traceback
    if not data or "script" not in data or "module" not in data:
        return jsonify({"success": False, "error": "Missing 'script' or 'module' field"}), 400

    script = data["script"]
    module_config = data["module"]

    # --- Step 1: exec script ---
    try:
        import numpy as np
        local_ns: dict = {"__builtins__": __builtins__, "np": np, "numpy": np}
        exec(compile(script, "<testbench>", "exec"), local_ns)
    except Exception as e:
        return jsonify({"success": True, "pass": False, "error": f"Script error: {e}", "clocks": 0, "signals": {}, "metadata": None}), 200

    inputs = local_ns.get("inputs")
    if not isinstance(inputs, dict):
        return jsonify({"success": True, "pass": False, "error": "Script must define 'inputs' as a dict", "clocks": 0, "signals": {}, "metadata": None}), 200

    inputs_sanitised = {str(k): [int(round(float(v))) for v in vs] for k, vs in inputs.items()}
    verify_fn = local_ns.get("verify")

    # --- Step 2: batch simulate ---
    n_clocks = max((len(v) for v in inputs_sanitised.values()), default=1)
    if n_clocks == 0:
        return jsonify({"success": True, "pass": False, "error": "Input vectors are empty", "clocks": 0, "signals": {}, "metadata": None}), 200

    source = None
    try:
        source, _, _, _ = generate_amaranth(module_config, simulation_mode=True)
        cls = _load_amaranth_class(source, "_flow_sim_test")
    except IRValidationError as e:
        return _ir_validation_response(e)
    except Exception as e:
        error_detail = str(e)
        if isinstance(e, SyntaxError) and e.lineno and source:
            lines = source.split('\n')
            if e.lineno <= len(lines):
                error_detail += f"\n  Line {e.lineno}: {lines[e.lineno - 1]!r}"
        logger.error(f"run_test module compile error: {error_detail}\n{source or '(no source)'}")
        return jsonify({"success": True, "pass": False, "error": f"Module compile error: {error_detail}", "clocks": 0, "signals": {}, "metadata": None}), 200

    try:
        from amaranth.sim import Simulator

        dut = cls()
        sim = Simulator(dut)
        is_sequential = has_sequential_blocks(module_config["graph"]["nodes"])
        if is_sequential:
            sim.add_clock(CLOCK_PERIOD, phase=CLOCK_PHASE)

        # Use a plain dict with dynamic key creation so that internal signals
        # added to dut._sigs during elaborate() are captured automatically.
        recordings: dict[str, list] = {}

        def _merge_sub_sigs(dut):
            """Recursively merge child _sigs into dut._sigs with prefixes after elaboration."""
            for prefix, child in getattr(dut, '_sub_sigs', []):
                _merge_sub_sigs(child)
                for k, v in child._sigs.items():
                    dut._sigs[prefix + k] = v

        async def testbench(ctx):
            _merge_sub_sigs(dut)
            for i in range(n_clocks):
                for sig_name, values in inputs_sanitised.items():
                    sig = dut._sigs.get(sig_name)
                    if sig is not None and i < len(values):
                        try:
                            ctx.set(sig, int(values[i]))
                        except Exception:
                            pass
                if is_sequential:
                    await ctx.tick()
                    check_hardware_faults(ctx, dut, i + 1)
                else:
                    await ctx.delay(SETTLE_INTERVAL)
                # Record AFTER settle — ctx.set() updates `next`; only after an await
                # does commit() copy next→curr so ctx.get() returns the correct value.
                for name, sig in dut._sigs.items():
                    if name not in recordings:
                        recordings[name] = []
                    recordings[name].append(ctx.get(sig))

        sim.add_testbench(testbench)
        waveform = io.StringIO()
        with sim.write_vcd(waveform, traces=list(dut._sigs.values())):
            sim.run()
        artifacts = {"vcd": {"format": "vcd", "content": annotate_vcd(waveform.getvalue(), is_sequential, n_clocks)},
                     "stimulus": inputs_sanitised}
    except HardwareFault as e:
        return jsonify({"success":True,"pass":False,"error":str(e),"diagnostics":e.diagnostics,"clocks":0,"signals":{},"metadata":None}), 200
    except Exception as e:
        logger.exception("run_test: simulation error")
        return jsonify({"success": True, "pass": False, "error": f"Simulation error: {e}", "clocks": 0, "signals": {}, "metadata": None}), 200

    # --- Step 3: verify ---
    metadata = None
    plots = None
    if callable(verify_fn):
        try:
            import inspect
            _vparams = len(inspect.signature(verify_fn).parameters)
            result = verify_fn(recordings, {}) if _vparams >= 2 else verify_fn(recordings)
            if isinstance(result, dict):
                plots = result.pop("plots", None)  # extract plots; leave the rest as metadata
                metadata = result if result else None
        except AssertionError as e:
            return jsonify({"success": True, "pass": False, "failureKind": "assertion", "error": traceback.format_exc(), "clocks": n_clocks, "signals": recordings, "metadata": None, "plots": None, **artifacts}), 200
        except Exception as e:
            return jsonify({"success": True, "pass": False, "error": f"verify() error: {traceback.format_exc()}", "clocks": n_clocks, "signals": recordings, "metadata": None, "plots": None, **artifacts}), 200

    interpreted = _interpret_signals(recordings, module_config)
    return jsonify({"success": True, "pass": True, "clocks": n_clocks, "signals": recordings, "interpreted": interpreted, "sequential": is_sequential, "metadata": metadata, "plots": plots, "error": None, **artifacts}), 200

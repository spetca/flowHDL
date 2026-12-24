from flask import Blueprint, request, jsonify
import logging
import importlib.util
import tempfile
import os
import re
from functools import lru_cache
import hashlib
import json
from app.services.hdl_generator import generate_validated_amaranth
from app.services.hdl_generator.graph_utils import has_sequential_blocks, build_signal_info_map
from app.services.ir_schema import IRValidationError, normalize_and_validate_ir
from app.services.design_identity import design_revision
from app.services.probe_manifest import build_probe_manifest, select_probe_values
from app.services.experiments import prepare_experiment, describe_channels
from app.services.hardware_faults import HardwareFault
from app.services.memory_session import validate_memory_session, restore_memory_session, capture_memory_session
from app.services.simulation_io import physical_drives, sample_periods
from app.services.waveform_timing import CLOCK_PERIOD, CLOCK_PHASE, annotate_vcd

simulate_bp = Blueprint('simulation', __name__)
logger = logging.getLogger(__name__)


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
    # Keep class identity stable for identical generated hardware.
    unique_name = "FlowSim_" + hashlib.sha256(source.encode()).hexdigest()[:24]
    matches = list(re.finditer(r'(?m)^class (\w+)\(Elaboratable\):', source))
    if matches:
        last = matches[-1]
        source = source[:last.start()] + f'class {unique_name}(Elaboratable):' + source[last.end():]
    with tempfile.TemporaryDirectory(prefix="flow-model-") as directory:
        tmp = os.path.join(directory, "model.py")
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(source)
        spec = importlib.util.spec_from_file_location(tag, tmp)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return getattr(mod, unique_name)


def _compile_model(module):
    normalized, _ = normalize_and_validate_ir(module, required_capability="hardwareSimulation")
    source, _, _, _ = generate_validated_amaranth(normalized, simulation_mode=True)
    return _load_amaranth_class(source), design_revision(normalized), normalized


@lru_cache(maxsize=4)
def _cached_model(document):
    # Only compiled code and the normalized graph are shared. Never cache simulation state.
    return _compile_model(json.loads(document))


def _interactive_model(module):
    document = json.dumps(module, sort_keys=True, separators=(",", ":"))
    if len(document) > 4 * 1024 * 1024:
        return _compile_model(module)
    return _cached_model(document)


# ---------------------------------------------------------------------------
# Tick-by-tick interactive simulation
# ---------------------------------------------------------------------------
@simulate_bp.route('/amaranth', methods=['POST'])
def simulate_amaranth():
    """Advance held inputs or an inputVectors chunk, and return exact resumable state.

    Held inputs yield one initial sample and every post-edge sample. Varying
    vectors yield every pre-edge sample and the last post-edge sample.
    """
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or "module" not in data:
        return jsonify({"success": False, "error": "Missing 'module' field"}), 400

    module_config = data["module"]
    varying = "inputVectors" in data
    inputs = data.get("inputVectors" if varying else "inputs", {})
    if not isinstance(inputs, dict) or (varying and "inputs" in data):
        return jsonify(success=False, error="Supply one inputs or inputVectors object"), 400
    vectors = inputs if varying else {name: [value] for name, value in inputs.items()}
    encoding = data.get("integerEncoding", "number")
    if encoding not in ("number", "decimal-string"):
        return jsonify(success=False, error="Unsupported integerEncoding"), 400
    reset_asserted = data.get("reset", False)
    if not isinstance(reset_asserted, bool):
        return jsonify({"success": False, "error": "'reset' must be a boolean"}), 400
    legacy_state = data.get("state", {})
    session_state = data.get("sessionState")
    if not isinstance(legacy_state, dict) or (legacy_state and session_state is not None):
        return jsonify(success=False, error="Invalid legacy register state"), 400
    if legacy_state:
        session_state = {"format": "flow-sim-state", "version": 1, "values": legacy_state}
    if session_state is not None:
        if not isinstance(session_state, dict) or session_state.get("format") != "flow-sim-state" or type(session_state.get("version")) is not int or session_state.get("version") not in (1, 2) or not isinstance(session_state.get("values"), dict):
            return jsonify({"success": False, "error": "Invalid flow-sim-state v1/v2 payload"}), 400
        if session_state["version"] == 2 and (not isinstance(session_state.get("memories"), dict) or not isinstance(session_state.get("designRevision"), str)):
            return jsonify({"success": False, "error": "Simulation state v2 requires memories and designRevision"}), 400
    requested_probes = data.get("probes")
    if requested_probes is not None and (not isinstance(requested_probes, list) or not all(isinstance(p, str) for p in requested_probes)):
        return jsonify({"success": False, "error": "'probes' must be an array of stable probe IDs"}), 400
    n_clocks = data.get("clocks", 1)
    if isinstance(n_clocks, bool) or not isinstance(n_clocks, int) or not 0 <= n_clocks <= 1000:
        return jsonify({"success": False, "error": "'clocks' must be an integer from 0 to 1000"}), 400

    try:
        cls, revision, module_config = _interactive_model(module_config)
    except IRValidationError as e:
        return _ir_validation_response(e)
    except ValueError as e:
        return jsonify({"success": False, "error": str(e)}), 422
    except Exception as e:
        logger.exception("Failed to load module for tick simulation")
        return jsonify({"success": False, "error": f"Module load failed: {e}"}), 500

    try:
        from amaranth.sim import Simulator

        dut = cls()
        sim = Simulator(dut)

        is_sequential = has_sequential_blocks(module_config["graph"]["nodes"])
        if is_sequential:
            sim.add_clock(CLOCK_PERIOD, phase=CLOCK_PHASE)
        _merge_sim_signals(dut)
        steps = []
        memory_session = None
        try:
            validate_memory_session(dut, session_state, revision)
            drives = physical_drives(module_config, dut, vectors, max(1, n_clocks))
        except ValueError as error:
            return jsonify(success=False, error=str(error)), 422
        probe_manifest = build_probe_manifest(module_config)
        known_probe_ids = {entry["id"] for entry in probe_manifest}
        unknown_probes = sorted(set(requested_probes or []) - known_probe_ids)
        if unknown_probes:
            return jsonify({
                "success": False,
                "error": "Unknown stable probe ID",
                "unknownProbes": unknown_probes,
            }), 422

        # The final pair drives graph inspection. Only requested probes need
        # history for intermediate samples in a multi-clock editor request.
        recorded = _recorded_signals(dut, probe_manifest, requested_probes) if varying else dut._sigs
        port_info = build_signal_info_map(module_config["graph"]["nodes"], module_config["graph"]["edges"])

        async def testbench(ctx):
            nonlocal memory_session
            restore_memory_session(ctx, dut, session_state)
            async for clock, phase in sample_periods(ctx, dut, drives, is_sequential,
                                                    [reset_asserted] * max(1, n_clocks), n_clocks,
                                                    "vectors" if varying else "held"):
                table = dut._sigs if clock >= n_clocks - 1 else recorded
                values = {name: ctx.get(signal) for name, signal in table.items()}
                interpreted = {}
                for name, value in values.items():
                    port = port_info.get(name)
                    if port and port.get("dataType") == "fixed" and port.get("fractionBits", 0) > 0:
                        interpreted[name] = value / (2 ** port["fractionBits"])
                if encoding == "decimal-string":
                    values = {name: str(value) for name, value in values.items()}
                step = {"clock": clock, "phase": phase, "signals": values,
                        "probeValues": select_probe_values(values, probe_manifest, requested_probes)}
                if interpreted:
                    step["interpreted"] = interpreted
                steps.append(step)
            memory_session = capture_memory_session(ctx, dut, revision)

        sim.add_testbench(testbench)
        sim.run()

        return jsonify({
            "success": True,
            "traceFormatVersion": 1,
            "probeManifestVersion": 1,
            "probeManifest": probe_manifest,
            "sessionState": memory_session,
            "integerEncoding": encoding,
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
# Batch simulation of supplied vectors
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
    return _simulate_batch(request.get_json(silent=True))


def _recorded_signals(dut, probe_manifest, requested):
    if not requested:
        return dut._sigs
    selected = set(requested)
    names = {p["runtimeName"] for p in probe_manifest if p["id"] in selected}
    return {name: dut._sigs[name] for name in names}


def _simulate_batch(data, *, record_names=None, normalized=False):
    """Shared hardware runner; both legacy batch and logical experiments use this."""
    if not isinstance(data, dict) or "module" not in data:
        return jsonify({"success": False, "error": "Missing 'module' field"}), 400

    module_config = data["module"]
    inputs_by_time = data.get("inputs", {})  # {sig_name: [v0, v1, ...]}
    if not isinstance(inputs_by_time, dict) or any(not isinstance(row, list) for row in inputs_by_time.values()):
        return jsonify(success=False, error="Inputs must be an object of physical sample arrays"), 422
    encoding = data.get("integerEncoding", "number")
    if encoding not in ("number", "decimal-string"):
        return jsonify(success=False, error="Unsupported integerEncoding"), 400
    controls = data.get("controls", {})
    if not isinstance(controls, dict) or set(controls) - {"reset"}:
        return jsonify({"success": False, "error": "'controls' must be an object"}), 400
    reset_by_time = controls.get("reset", [])
    if not isinstance(reset_by_time, list) or any(not isinstance(value, bool) for value in reset_by_time):
        return jsonify({"success": False, "error": "'controls.reset' must be an array of booleans"}), 400
    sample_phase = data.get("samplePhase", "post_edge")
    if sample_phase not in ("pre_edge", "post_edge"):
        return jsonify({"success": False, "error": "Unsupported samplePhase"}), 400
    include_vcd = data.get("vcd", False) is True
    requested_probes = data.get("probes")
    if requested_probes is not None and (not isinstance(requested_probes, list) or not all(isinstance(p, str) for p in requested_probes)):
        return jsonify({"success": False, "error": "'probes' must be an array of stable probe IDs"}), 400

    if not inputs_by_time and "clocks" not in data:
        return jsonify({"success": False, "error": "No input vectors provided"}), 400
    n_clocks = data.get("clocks", max((len(v) for v in inputs_by_time.values()), default=0))
    if type(n_clocks) is not int or not 0 <= n_clocks <= 100000:
        return jsonify({"success": False, "error": "clocks must be an integer from 1 to 100000"}), 400
    if len(reset_by_time) > n_clocks:
        return jsonify(success=False, error="Reset sequence exceeds capture length"), 422
    if n_clocks == 0:
        return jsonify({"success": False, "error": "Input vectors are empty"}), 400

    try:
        if not normalized:
            module_config, _ = normalize_and_validate_ir(module_config, required_capability="hardwareSimulation")
        source, _, _, _ = generate_validated_amaranth(module_config, simulation_mode=True)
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
        if is_sequential:
            sim.add_clock(CLOCK_PERIOD, phase=CLOCK_PHASE)

        probe_manifest = build_probe_manifest(module_config)
        if record_names is not None:
            probe_manifest = [p for p in probe_manifest if p["runtimeName"] in record_names]
        known_probe_ids = {entry["id"] for entry in probe_manifest}
        unknown_probes = sorted(set(requested_probes or []) - known_probe_ids)
        if unknown_probes:
            return jsonify({
                "success": False,
                "error": "Unknown stable probe ID",
                "unknownProbes": unknown_probes,
            }), 422

        recorded = _recorded_signals(dut, probe_manifest, requested_probes)
        if record_names is not None:
            recorded = {name: sig for name, sig in recorded.items() if name in record_names}
        try:
            drives = physical_drives(module_config, dut, inputs_by_time, n_clocks)
        except ValueError as error:
            return jsonify(success=False, error=str(error)), 422
        recordings = {name: [] for name in recorded}
        columns = [(signal, recordings[name]) for name, signal in recorded.items()]

        async def testbench(ctx):
            async for _ in sample_periods(ctx, dut, drives, is_sequential, reset_by_time, n_clocks, sample_phase):
                for signal, column in columns:
                    column.append(ctx.get(signal))

        sim.add_testbench(testbench)
        vcd_content = None
        if include_vcd:
            with tempfile.NamedTemporaryFile(suffix=".vcd", delete=False) as vcd_file:
                vcd_path = vcd_file.name
            try:
                with sim.write_vcd(vcd_path, traces=list(recorded.values())):
                    sim.run()
                with open(vcd_path, encoding="utf-8") as vcd_file:
                    vcd_content = annotate_vcd(vcd_file.read(), is_sequential, n_clocks, sample_phase)
            finally:
                os.unlink(vcd_path)
        else:
            sim.run()
        interpreted = _interpret_signals(recordings, module_config)
        if encoding == "decimal-string":
            for name, values in recordings.items():
                recordings[name] = list(map(str, values))
        probe_values = select_probe_values(recordings, probe_manifest, requested_probes)
        return {
            "success": True,
            "traceFormatVersion": 1,
            "samplePhase": sample_phase,
            "integerEncoding": encoding,
            "probeManifestVersion": 1,
            "probeManifest": probe_manifest,
            "probeValues": probe_values,
            **({"vcd": {"format": "vcd", "content": vcd_content}} if vcd_content is not None else {}),
            "clocks": n_clocks,
            "signals": recordings,
            "interpreted": interpreted,
            "sequential": is_sequential,
            "controls": {"reset": [bool(reset_by_time[i]) if i < len(reset_by_time) else False for i in range(n_clocks)]},
        }, 200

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
    batch["integerEncoding"] = "decimal-string"
    result, status = _simulate_batch(batch, record_names=names, normalized=True)
    if status != 200:
        return result, status
    result.pop("interpreted", None)
    result.update(experimentFormatVersion=1, channels=channels, start="fresh")
    result["designRevision"] = design_revision(batch["module"])
    return jsonify(result), 200


# Run test — exec script, batch simulate, call verify() — single round-trip
# ---------------------------------------------------------------------------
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

    try:
        # NumPy scalars need conversion, Python integers must stay exact.
        vectors = {str(k): [v.item() if isinstance(v, np.generic) else v for v in vs]
                   for k, vs in inputs.items()}
        module, _ = normalize_and_validate_ir(module_config, required_capability="hardwareSimulation")
    except IRValidationError as error:
        return _ir_validation_response(error)
    except (ValueError, TypeError) as error:
        return jsonify(success=False, error=str(error)), 422
    verify_fn = local_ns.get("verify")
    n_clocks = max(map(len, vectors.values()), default=1)
    batch = {"module": module, "inputs": vectors, "clocks": n_clocks, "vcd": True}
    result, status = _simulate_batch(batch, normalized=True)
    if status != 200:
        return result, status
    recordings = result["signals"]
    is_sequential = result["sequential"]
    # Freeze the replay evidence before calling a potentially mutating verify().
    capture = {"id": "run-1", "module": module_config, "clocks": n_clocks,
               "sequential": is_sequential, "designRevision": design_revision(module),
               "probeManifest": result["probeManifest"], "channels": describe_channels(module),
               "signals": {key: list(map(str, values)) for key, values in recordings.items()}}
    artifacts = {"vcd": result["vcd"], "stimulus": vectors, "captures": [capture]}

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

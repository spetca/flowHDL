"""Run generated hardware in the Amaranth simulator.

The three entry points take JSON-compatible requests and return JSON-compatible results, with no web framework:

* ``simulate_batch``: physical input vectors through one run,
* ``simulate_steps``: a few clocks at a time, resuming from an exact state,
* ``simulate_experiment``: logical inputs by name, with exact decimal samples.

A malformed request raises ``RequestError``. An unusable design or stimulus raises ``ValueError``
(``IRValidationError`` for design errors), and a fault that the hardware reports raises ``HardwareFault``.
"""
from collections.abc import Callable
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import tempfile

from amaranth.sim import Simulator

from flow_compiler.design_identity import design_revision
from flow_compiler.experiments import prepare_experiment
from flow_compiler.graph_utils import build_signal_info_map, has_sequential_blocks
from flow_compiler.hdl_generator import generate_validated_amaranth
from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_compiler.memory_session import capture_memory_session, restore_memory_session, validate_memory_session
from flow_compiler.probe_manifest import build_probe_manifest, select_probe_values
from flow_compiler.signals import port_format
from flow_compiler.simulation_io import physical_drives, sample_periods
from flow_compiler.source_loading import load_design_class
from flow_compiler.waveform_timing import CLOCK_PERIOD, CLOCK_PHASE, annotate_vcd

MAXIMUM_BATCH_CLOCKS = 100_000
MAXIMUM_STEP_CLOCKS = 1000


class RequestError(ValueError):
    """The request itself has the wrong shape, whatever the design."""


class UnknownProbes(ValueError):
    def __init__(self, probes: list[str]):
        super().__init__("Unknown stable probe ID")
        self.probes = probes


class ModelLoadError(RuntimeError):
    """The generated hardware could not be loaded into the simulator."""


def _require(condition, message: str) -> None:
    if not condition:
        raise RequestError(message)


def _encoding(data: dict) -> str:
    encoding = data.get("integerEncoding", "number")
    _require(encoding in ("number", "decimal-string"), "Unsupported integerEncoding")
    return encoding


def _requested_probes(data: dict) -> list[str] | None:
    probes = data.get("probes")
    _require(probes is None or (isinstance(probes, list) and all(isinstance(p, str) for p in probes)),
             "'probes' must be an array of stable probe IDs")
    return probes


# ---------------------------------------------------------------------------
# Models
# ---------------------------------------------------------------------------
def _load_model(source: str):
    # Keep class identity stable for identical generated hardware.
    try:
        return load_design_class(source, "FlowSim_" + hashlib.sha256(source.encode()).hexdigest()[:24])[0]
    except Exception as error:
        raise ModelLoadError(f"Module load failed: {error}") from error


def _compile_model(module: dict):
    normalized, _ = normalize_and_validate_ir(module, required_capability="hardwareSimulation")
    source, _, _, _ = generate_validated_amaranth(normalized, simulation_mode=True)
    return _load_model(source), design_revision(normalized), normalized


@lru_cache(maxsize=4)
def _cached_model(document: str):
    # Only compiled code and the normalized graph are shared. Never cache simulation state.
    return _compile_model(json.loads(document))


def _interactive_model(module: dict):
    document = json.dumps(module, sort_keys=True, separators=(",", ":"))
    if len(document) > 4 * 1024 * 1024:
        return _compile_model(module)
    return _cached_model(document)


def _merge_child_signals(dut) -> None:
    """Merge recursively elaborated child observation and state tables."""
    for prefix, child in getattr(dut, "_sub_sigs", []):
        _merge_child_signals(child)
        for key, signal in child._sigs.items():
            dut._sigs[prefix + key] = signal
        for key, signal in child._state_sigs.items():
            dut._state_sigs[prefix + key] = signal
        for key, memory in getattr(child, "_memories", {}).items():
            dut._memories[prefix + key] = memory


def _simulator(cls, module: dict):
    """Return the hardware, its simulator and whether the design has a clock."""
    dut = cls()
    simulator = Simulator(dut)
    sequential = has_sequential_blocks(module["graph"]["nodes"])
    if sequential:
        simulator.add_clock(CLOCK_PERIOD, phase=CLOCK_PHASE)
    _merge_child_signals(dut)
    return dut, simulator, sequential


def _check_probes(manifest: list[dict], requested: list[str] | None) -> None:
    unknown = sorted(set(requested or []) - {entry["id"] for entry in manifest})
    if unknown:
        raise UnknownProbes(unknown)


def _recorded_signals(dut, manifest: list[dict], requested: list[str] | None) -> dict:
    if not requested:
        return dut._sigs
    selected = set(requested)
    return {name: dut._sigs[name] for name in {p["runtimeName"] for p in manifest if p["id"] in selected}}


def _fixed_point_fractions(module: dict) -> dict[str, int]:
    """The fraction bits of the signals whose integer samples stand for another value."""
    ports = build_signal_info_map(module["graph"]["nodes"], module["graph"]["edges"])
    forms = {name: port_format(port) for name, port in ports.items()}
    return {name: form.fraction for name, form in forms.items() if form.fraction and not form.complex}


def _actual_value(raw: int, fraction: int) -> int | float:
    if fraction < 0:
        return raw << -fraction
    try:
        return raw / (1 << fraction)
    except OverflowError:  # Too large for a float, so the fraction does not matter.
        return raw >> fraction


def interpret_signals(signals: dict, module: dict) -> dict:
    """Real-world values of the fixed-point signals only. The exact integers in `signals` stay unchanged."""
    fractions = _fixed_point_fractions(module)
    return {name: [_actual_value(value, fractions[name]) for value in values] for name, values in signals.items() if name in fractions}


# ---------------------------------------------------------------------------
# Tick-by-tick interactive simulation
# ---------------------------------------------------------------------------
def _session_state(data: dict) -> dict | None:
    legacy, state = data.get("state", {}), data.get("sessionState")
    _require(isinstance(legacy, dict) and not (legacy and state is not None), "Invalid legacy register state")
    if legacy:
        state = {"format": "flow-sim-state", "version": 1, "values": legacy}
    if state is None:
        return None
    _require(isinstance(state, dict) and state.get("format") == "flow-sim-state"
             and type(state.get("version")) is int and state["version"] in (1, 2)
             and isinstance(state.get("values"), dict), "Invalid flow-sim-state v1/v2 payload")
    _require(state["version"] == 1 or (isinstance(state.get("memories"), dict)
                                       and isinstance(state.get("designRevision"), str)),
             "Simulation state v2 requires memories and designRevision")
    return state


def simulate_steps(data: dict) -> dict:
    """Advance held inputs or an inputVectors chunk, and return exact resumable state.

    Held inputs yield one initial sample and every post-edge sample. Varying
    vectors yield every pre-edge sample and the last post-edge sample.
    ``elapsedClocks`` is the number of clocks that the session ran before, so
    that a failure names the right clock.
    """
    _require(isinstance(data, dict) and "module" in data, "Missing 'module' field")
    varying = "inputVectors" in data
    inputs = data.get("inputVectors" if varying else "inputs", {})
    _require(isinstance(inputs, dict) and not (varying and "inputs" in data),
             "Supply one inputs or inputVectors object")
    vectors = inputs if varying else {name: [value] for name, value in inputs.items()}
    encoding = _encoding(data)
    reset = data.get("reset", False)
    _require(isinstance(reset, bool), "'reset' must be a boolean")
    session_state = _session_state(data)
    requested = _requested_probes(data)
    clocks = data.get("clocks", 1)
    _require(type(clocks) is int and 0 <= clocks <= MAXIMUM_STEP_CLOCKS,
             f"'clocks' must be an integer from 0 to {MAXIMUM_STEP_CLOCKS}")
    elapsed = data.get("elapsedClocks", 0)
    _require(type(elapsed) is int and elapsed >= 0, "'elapsedClocks' must be a nonnegative integer")

    cls, revision, module = _interactive_model(data["module"])
    dut, simulator, sequential = _simulator(cls, module)
    validate_memory_session(dut, session_state, revision)
    drives = physical_drives(module, dut, vectors, max(1, clocks))
    manifest = build_probe_manifest(module)
    _check_probes(manifest, requested)

    # The final pair drives graph inspection. Only requested probes need
    # history for intermediate samples in a multi-clock editor request.
    recorded = _recorded_signals(dut, manifest, requested) if varying else dut._sigs
    fractions = _fixed_point_fractions(module)
    steps = []
    memory_session = None

    async def testbench(ctx):
        nonlocal memory_session
        restore_memory_session(ctx, dut, session_state)
        async for clock, phase in sample_periods(ctx, dut, drives, sequential, [reset] * max(1, clocks), clocks,
                                                 "vectors" if varying else "held", elapsed):
            table = dut._sigs if clock >= clocks - 1 else recorded
            values = {name: ctx.get(signal) for name, signal in table.items()}
            interpreted = {name: _actual_value(value, fractions[name]) for name, value in values.items() if name in fractions}
            if encoding == "decimal-string":
                values = {name: str(value) for name, value in values.items()}
            step = {"clock": clock, "phase": phase, "signals": values,
                    "probeValues": select_probe_values(values, manifest, requested)}
            if interpreted:
                step["interpreted"] = interpreted
            steps.append(step)
        memory_session = capture_memory_session(ctx, dut, revision)

    simulator.add_testbench(testbench)
    simulator.run()
    return {"success": True, "traceFormatVersion": 1, "probeManifestVersion": 1, "probeManifest": manifest,
            "sessionState": memory_session, "integerEncoding": encoding, "steps": steps,
            "sequential": sequential, "controls": {"reset": reset}}


# ---------------------------------------------------------------------------
# Batch simulation of supplied vectors
# ---------------------------------------------------------------------------
def simulate_batch(data: dict, *, record_names: set[str] | None = None, normalized: bool = False,
                   on_clock: Callable[[int, int], None] | None = None) -> dict:
    """Run complete input vectors in one simulation. The simulator owns the register state.

    ``inputs`` maps physical signal names to one integer per clock, and ``samplePhase`` is ``post_edge``
    (default) or ``pre_edge``. The result maps every signal to its samples. ``on_clock`` receives the current
    clock and the number of clocks, so that a long run can report its position.
    """
    _require(isinstance(data, dict) and "module" in data, "Missing 'module' field")
    inputs = data.get("inputs", {})
    if not isinstance(inputs, dict) or any(not isinstance(row, list) for row in inputs.values()):
        raise ValueError("Inputs must be an object of physical sample arrays")
    encoding = _encoding(data)
    controls = data.get("controls", {})
    _require(isinstance(controls, dict) and not set(controls) - {"reset"}, "'controls' must be an object")
    resets = controls.get("reset", [])
    _require(isinstance(resets, list) and all(isinstance(value, bool) for value in resets),
             "'controls.reset' must be an array of booleans")
    phase = data.get("samplePhase", "post_edge")
    _require(phase in ("pre_edge", "post_edge"), "Unsupported samplePhase")
    requested = _requested_probes(data)
    _require(inputs or "clocks" in data, "No input vectors provided")
    clocks = data.get("clocks", max((len(row) for row in inputs.values()), default=0))
    _require(type(clocks) is int and 0 <= clocks <= MAXIMUM_BATCH_CLOCKS,
             f"clocks must be an integer from 1 to {MAXIMUM_BATCH_CLOCKS}")
    if len(resets) > clocks:
        raise ValueError("Reset sequence exceeds capture length")
    _require(clocks, "Input vectors are empty")

    module = data["module"]
    if not normalized:
        module, _ = normalize_and_validate_ir(module, required_capability="hardwareSimulation")
    source, _, _, _ = generate_validated_amaranth(module, simulation_mode=True)
    dut, simulator, sequential = _simulator(_load_model(source), module)

    manifest = build_probe_manifest(module)
    if record_names is not None:
        manifest = [entry for entry in manifest if entry["runtimeName"] in record_names]
    _check_probes(manifest, requested)
    recorded = _recorded_signals(dut, manifest, requested)
    if record_names is not None:
        recorded = {name: signal for name, signal in recorded.items() if name in record_names}
    drives = physical_drives(module, dut, inputs, clocks)
    signals = {name: [] for name in recorded}
    columns = [(signal, signals[name]) for name, signal in recorded.items()]

    async def testbench(ctx):
        done = 0
        async for _ in sample_periods(ctx, dut, drives, sequential, resets, clocks, phase):
            for signal, column in columns:
                column.append(ctx.get(signal))
            done += 1
            if on_clock:
                on_clock(done, clocks)

    simulator.add_testbench(testbench)
    vcd = _run_with_vcd(simulator, recorded, sequential, clocks, phase) if data.get("vcd", False) is True else None
    if vcd is None:
        simulator.run()
    interpreted = interpret_signals(signals, module)
    if encoding == "decimal-string":
        signals = {name: list(map(str, values)) for name, values in signals.items()}
    return {
        "success": True, "traceFormatVersion": 1, "samplePhase": phase, "integerEncoding": encoding,
        "probeManifestVersion": 1, "probeManifest": manifest,
        "probeValues": select_probe_values(signals, manifest, requested),
        **({"vcd": {"format": "vcd", "content": vcd}} if vcd is not None else {}),
        "clocks": clocks, "signals": signals, "interpreted": interpreted, "sequential": sequential,
        "controls": {"reset": resets + [False] * (clocks - len(resets))},
    }


def _run_with_vcd(simulator, recorded: dict, sequential: bool, clocks: int, phase: str) -> str:
    with tempfile.TemporaryDirectory(prefix="flow-vcd-") as directory:
        path = Path(directory) / "trace.vcd"
        with simulator.write_vcd(str(path), traces=list(recorded.values())):
            simulator.run()
        return annotate_vcd(path.read_text(encoding="utf-8"), sequential, clocks, phase)


def simulate_experiment(payload: dict, *, on_clock: Callable[[int, int], None] | None = None) -> dict:
    """Version-one logical array protocol; exact samples are decimal strings on the wire."""
    try:
        batch, channels = prepare_experiment(payload)
    except (TypeError, KeyError) as error:
        raise ValueError(str(error)) from error
    names = None
    if payload.get("capture") == "ports":
        names = {pin["name"] for channel in channels for pin in channel["physical"]}
    result = simulate_batch({**batch, "integerEncoding": "decimal-string"}, record_names=names, normalized=True,
                            on_clock=on_clock)
    del result["interpreted"]
    return {**result, "experimentFormatVersion": 1, "channels": channels, "start": "fresh",
            "designRevision": design_revision(batch["module"])}

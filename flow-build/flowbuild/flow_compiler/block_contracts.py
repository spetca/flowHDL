"""Declarative block capability, parameter, signal, and timing contracts."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from functools import lru_cache
import json
import os
from pathlib import Path
from typing import Any
from flow_compiler.signal_routing import validate_signal_routing
from flow_compiler.fir_configuration import resolve_fir_coefficients
from flow_compiler.memory_format import (ram_storage_format, resolve_ram_image, validate_ram_address,
                                         validate_ram_config, validate_rom_image)
from flow_compiler.output_formats import output_format_errors


def _catalog_path() -> Path:
    """An installed package carries its own copy. A checkout and the desktop app share one with the editor."""
    name = "block-contracts.v1.json"
    here = Path(__file__).resolve()
    if os.environ.get("FLOW_SCHEMA_DIR"):
        return Path(os.environ["FLOW_SCHEMA_DIR"]) / name
    packaged = here.with_name(name)
    return packaged if packaged.exists() else here.parents[3] / "schemas" / name


CATALOG_PATH = _catalog_path()


@dataclass(frozen=True)
class ContractViolation:
    code: str
    message: str
    node_id: str
    port_id: str | None = None
    node_path: tuple[str, ...] | None = None


@lru_cache(maxsize=1)
def get_block_contract_catalog() -> dict[str, Any]:
    """Load and minimally self-check the shared catalog once per process."""
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    if catalog.get("format") != "flow-block-contracts" or catalog.get("formatVersion") != 1:
        raise RuntimeError(f"Unsupported block contract catalog: {CATALOG_PATH}")
    profiles, blocks = catalog.get("signalProfiles"), catalog.get("blocks")
    if not isinstance(profiles, dict) or not isinstance(blocks, dict):
        raise RuntimeError("Block contract catalog requires signalProfiles and blocks objects")
    for kind, contract in blocks.items():
        profile = contract.get("signalProfile")
        if profile not in profiles:
            raise RuntimeError(f"Block contract {kind!r} references missing profile {profile!r}")
    return catalog


EXPERIMENTAL_ALTERNATIVES = {
    'fft': ' (or use the flow.fft library generator: radix-2 streaming FFT, 4 to 4096 points)',
    'cordic': ' (or use the flow.cordic_rotator library generator)',
}


def public_block_contract_catalog() -> dict[str, Any]:
    return deepcopy(get_block_contract_catalog())


def _kind_and_contract(data: dict) -> tuple[str, dict | None]:
    # Imported subsystem IDs may be their module name. Embedded graph presence is
    # the semantic discriminator and resolves to the shared subsystem contract.
    kind = "module" if isinstance(data.get("graph"), dict) else str(data.get("id", ""))
    return kind, get_block_contract_catalog()["blocks"].get(kind)


def _parameter_values(data: dict, contract: dict) -> tuple[dict[str, Any], list[ContractViolation]]:
    node_id = str(data.get("_nodeId", ""))
    specs = contract["parameters"]
    raw = data.get("params", [])
    if not isinstance(raw, list):
        return {}, [ContractViolation("E_BLOCK_PARAMETERS_INVALID", "Block parameters must be an array", node_id)]
    values: dict[str, Any] = {}
    violations: list[ContractViolation] = []
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            violations.append(ContractViolation(
                "E_BLOCK_PARAMETER_INVALID", "Each block parameter must have a string id", node_id
            ))
            continue
        param_id = item["id"]
        if param_id in values:
            violations.append(ContractViolation(
                "E_BLOCK_PARAMETER_DUPLICATE", f"Parameter '{param_id}' is declared more than once", node_id
            ))
            continue
        values[param_id] = item.get("value")
    for param_id, spec in specs.items():
        if param_id not in values:
            if spec["required"]:
                violations.append(ContractViolation(
                    "E_BLOCK_PARAMETER_REQUIRED", f"Required parameter '{param_id}' is missing", node_id
                ))
            values[param_id] = spec.get("default")
    for param_id in values.keys() - specs.keys():
        violations.append(ContractViolation(
            "E_BLOCK_PARAMETER_UNKNOWN", f"Parameter '{param_id}' is not declared by this block contract", node_id
        ))
    return values, violations


def _integer_list(value: Any) -> list[int] | None:
    if not isinstance(value, str):
        return None
    pieces = value.split(",")
    if not pieces or any(not piece.strip() for piece in pieces):
        return None
    try:
        return [int(piece.strip()) for piece in pieces]
    except ValueError:
        return None


def _validate_parameters(data: dict, contract: dict) -> tuple[dict[str, Any], list[ContractViolation]]:
    node_id = str(data["_nodeId"])
    values, violations = _parameter_values(data, contract)
    if data.get('id') == 'fir':
        try:
            resolve_fir_coefficients(data.get('params', []))
        except ValueError as error:
            violations.append(ContractViolation('E_BLOCK_PARAMETER_RELATION', str(error), node_id))
    specs = contract["parameters"]
    for param_id, spec in specs.items():
        value = values.get(param_id)
        param_type = spec["type"]
        valid_type = {
            "boolean": type(value) is bool,
            "integer": type(value) is int,
            "number": type(value) in {int, float},
            "string": isinstance(value, str),
            "enum": value in spec.get("allowed", []),
            "integerList": _integer_list(value) is not None,
        }[param_type]
        if not valid_type:
            if param_type == "integer" and spec.get("minimum") is not None and spec.get("maximum") is not None:
                label = f"an integer between {spec['minimum']:g} and {spec['maximum']:g}"
            else:
                label = "comma-separated integers with no empty entries or trailing comma" if param_type == "integerList" else param_type
            violations.append(ContractViolation(
                "E_BLOCK_PARAMETER_TYPE", f"Parameter '{param_id}' must be {label}", node_id
            ))
            continue
        if param_type in {"integer", "number"}:
            minimum, maximum = spec.get("minimum"), spec.get("maximum")
            if (minimum is not None and value < minimum) or (maximum is not None and value > maximum):
                if minimum is not None and maximum is not None:
                    requirement = f"between {minimum:g} and {maximum:g}"
                elif minimum is not None:
                    requirement = f"at least {minimum:g}"
                else:
                    requirement = f"at most {maximum:g}"
                violations.append(ContractViolation(
                    "E_BLOCK_PARAMETER_RANGE", f"Parameter '{param_id}' must be {requirement}", node_id
                ))
        if param_type == "integerList":
            parsed = _integer_list(value) or []
            minimum, maximum = spec.get("minimumItems"), spec.get("maximumItems")
            if (minimum is not None and len(parsed) < minimum) or (maximum is not None and len(parsed) > maximum):
                violations.append(ContractViolation(
                    "E_BLOCK_PARAMETER_RANGE", f"Parameter '{param_id}' has an unsupported item count", node_id
                ))
            count_parameter = spec.get("itemsEqualToParameter")
            if count_parameter and type(values.get(count_parameter)) is int and len(parsed) != values[count_parameter]:
                violations.append(ContractViolation(
                    "E_BLOCK_PARAMETER_RELATION",
                    f"FIR {count_parameter} ({values[count_parameter]}) must match the number of coefficients ({len(parsed)})",
                    node_id,
                ))
    for relation in contract.get("parameterRelations", []):
        if relation == "bitSliceBounds" and all(type(values.get(k)) is int for k in ("lo", "hi")):
            input_ports = data.get("inputPorts", [])
            input_width = input_ports[0].get("widthValue") if input_ports else None
            if values["lo"] > values["hi"] or type(input_width) is int and values["hi"] >= input_width:
                violations.append(ContractViolation(
                    "E_BLOCK_PARAMETER_RELATION",
                    "Bit Slice requires 0 <= lo <= hi < input width",
                    node_id,
                ))
        if relation == "ncoPhaseGeometry" and all(type(values.get(k)) is int for k in ("phase_trunc", "lut_size", "accum_width")):
            if values["phase_trunc"] + values["lut_size"] > values["accum_width"]:
                violations.append(ContractViolation(
                    "E_BLOCK_PARAMETER_RELATION",
                    "NCO phase_trunc + lut_size must not exceed accum_width",
                    node_id,
                ))
    return values, violations


def _validate_signals(kind: str, data: dict, contract: dict, values: dict[str, Any]) -> list[ContractViolation]:
    node_id = str(data["_nodeId"])
    catalog = get_block_contract_catalog()
    profile = catalog["signalProfiles"][contract["signalProfile"]]
    controls = contract["interface"]["controlInputs"]
    violations: list[ContractViolation] = []
    input_ids = {str(port.get("id", "")) for port in data.get("inputPorts", []) if isinstance(port, dict)}
    for port_id, spec in controls.items():
        condition = spec["presentWhen"]
        expected = condition is None or values.get(condition) is True
        if (port_id in input_ids) != expected:
            state = "present" if expected else "absent"
            reason = "always" if condition is None else f"when '{condition}' is {str(expected).lower()}"
            violations.append(ContractViolation(
                "E_BLOCK_CONTROL_PORT",
                f"Control input '{port_id}' must be {state} {reason}",
                node_id, port_id,
            ))
    all_ports = data.get("inputPorts", []) + data.get("outputPorts", [])
    # Component lowerings require a bijection between data inputs and outputs.
    # Arithmetic handles real/complex promotion separately. Controls are scalar.
    rule = contract["inferenceRule"]
    inputs = [p for p in data.get("inputPorts", []) if p["id"] not in controls]
    outputs = data.get("outputPorts", [])
    if rule in {"preserve", "integer_gain", "negate", "bitwise_unary", "bitwise_binary",
                "mux", "demux", "concatenate", "bit_slice", "accumulate", "fir_declared_output",
                "explicit_quantize"} or kind == "compare":
        ports = inputs + outputs
        if rule == "explicit_quantize":
            valid = (len(inputs) == 1 and len(outputs) == 2 and
                     outputs[1]["signal"]["type"]["complexity"] == "real" and
                     outputs[1]["signal"]["timing"] == inputs[0]["signal"]["timing"])
            if not valid:
                violations.append(ContractViolation("E_BLOCK_SIGNAL_RELATION",
                    "Quantize requires a real overflow flag per lane", node_id))
            ports = inputs + outputs[:1]
        if ports and any(p["signal"]["timing"] != ports[0]["signal"]["timing"] or
                         p["signal"]["type"]["complexity"] != ports[0]["signal"]["type"]["complexity"]
                         for p in ports[1:]):
            violations.append(ContractViolation("E_BLOCK_SIGNAL_RELATION",
                f"{contract['displayName']} requires matching lane counts and complexity", node_id))
        elif rule == "preserve" and inputs and outputs and inputs[0]["signal"] != outputs[0]["signal"]:
            violations.append(ContractViolation("E_BLOCK_SIGNAL_RELATION",
                f"{contract['displayName']} must preserve the input format", node_id))
    if rule == "absolute":
        inputs, outputs = data.get('inputPorts', []), data.get('outputPorts', [])
        valid = len(inputs) == len(outputs) == 1
        if valid:
            source, target = inputs[0], outputs[0]
            width = source.get("widthValue", 0) + int(source.get("dataType") == "complex" and not source.get("signed"))
            valid = (target.get('dataType') != 'complex'
                     and not target.get('signed') and target.get('widthValue') == width and width <= 512
                     and target.get('fractionBits', 0) == source.get('fractionBits', 0)
                     and target.get('parallelization', 1) == source.get('parallelization', 1))
        if not valid:
            violations.append(ContractViolation('E_BLOCK_SIGNAL_RELATION',
                'Abs requires one unsigned real output with matching fraction and lanes. Width is W+1 for unsigned complex inputs and W otherwise (maximum 512)', node_id))
    coefficients = ()
    if kind == "fir":
        try:
            coefficients = tuple(resolve_fir_coefficients(data.get("params", []))[0])
        except ValueError:
            pass  # _validate_parameters reports it.
    violations.extend(ContractViolation(code, message, node_id, port_id) for code, message, port_id in
                      output_format_errors(kind, contract, values, inputs, outputs, coefficients))
    if rule == "mux" and type(values.get("numInputs")) is int:
        needed = max(1, (values["numInputs"] - 1).bit_length())
        selector = next((port for port in data.get("inputPorts", []) if port.get("id") == "sel"), None)
        if selector and selector["widthValue"] < needed:
            violations.append(ContractViolation(
                "E_BLOCK_SELECTOR_WIDTH",
                f"{contract['displayName']} selector 'sel' has {selector['widthValue']} bit(s), but choosing between "
                f"{values['numInputs']} inputs needs {needed}", node_id, "sel"))
    for port in all_ports:
        if not isinstance(port, dict):
            continue
        port_id = str(port.get("id", ""))
        signal = port.get("signal", {})
        signal_type, timing = signal.get("type", {}), signal.get("timing", {})
        scalar = signal_type.get("scalar", {})
        if port_id in controls:
            spec = controls[port_id]
            width = scalar.get("width")
            if (scalar.get("kind") != "integer" or type(width) is not int
                    or not spec["minimumWidth"] <= width <= spec["maximumWidth"]
                    or scalar.get("signed") != spec["signed"] or signal_type.get("complexity") != "real"
                    or signal_type.get("shape") != [] or timing.get("samplesPerCycle") != 1):
                violations.append(ContractViolation(
                    "E_BLOCK_CONTROL_SIGNAL",
                    f"Control input '{port_id}' must be real unsigned integer width "
                    f"{spec['minimumWidth']}..{spec['maximumWidth']} at one sample per cycle",
                    node_id, port_id,
                ))
            continue
        samples = timing.get("samplesPerCycle")
        supported = (
            scalar.get("kind") in profile["scalarKinds"]
            and signal_type.get("complexity") in profile["complexities"]
            and isinstance(signal_type.get("shape"), list)
            and len(signal_type["shape"]) <= profile["maxShapeRank"]
            and type(samples) is int
            and profile["samplesPerCycle"]["minimum"] <= samples <= profile["samplesPerCycle"]["maximum"]
        )
        if not supported:
            violations.append(ContractViolation(
                "E_BLOCK_SIGNAL_UNSUPPORTED",
                f"{contract['displayName']} currently supports {profile['description']}",
                node_id, port_id,
            ))
    if "sameFractionWidth" in contract.get("signalRelations", []):
        fractions = {port.get("fractionBits", 0) for port in all_ports if str(port.get("id", "")) not in controls}
        if len(fractions) > 1:
            violations.append(ContractViolation(
                "E_BLOCK_SIGNAL_RELATION",
                f"{contract['displayName']} input/output fractionBits must match; use an explicit Quantize block",
                node_id,
            ))
    return violations


def _resolve_timing_value(spec: dict, values: dict[str, Any]) -> int | None:
    if spec["kind"] == "fixed":
        return spec["value"]
    if spec["kind"] == "parameter":
        value = values.get(spec["parameter"])
        return value if type(value) is int else None
    return None


def annotate_and_validate_block_contracts(
    nodes: list,
    path: tuple[str, ...] = (),
    required_capability: str | None = None,
) -> list[ContractViolation]:
    """Validate nodes in-place and attach compiler-resolved contract/timing metadata."""
    violations: list[ContractViolation] = []
    for node in nodes:
        data = node.get("data", {})
        node_id = str(node.get("id", ""))
        data["_nodeId"] = node_id
        kind, contract = _kind_and_contract(data)
        # Low-level normalization accepts minimally shaped nodes so callers can
        # inspect schema diagnostics separately. A non-empty unknown kind is
        # still rejected: generators must never silently skip real blocks.
        if not kind:
            data.pop("_nodeId", None)
            continue
        if contract is None:
            violations.append(ContractViolation(
                "E_BLOCK_CONTRACT_MISSING",
                f"Block kind '{kind}' has no declarative contract and cannot be compiled safely",
                node_id, node_path=(*path, node_id),
            ))
            data.pop("_nodeId", None)
            continue
        if kind == "module" and data.get("id") in {"inPort", "outPort"}:
            # Boundary lookups identify ports by block ID, before they look for a graph.
            violations.append(ContractViolation(
                "E_BLOCK_KIND_RESERVED",
                f"A subsystem cannot use the block ID '{data['id']}', which is reserved for ports. Rename the module",
                node_id, node_path=(*path, node_id),
            ))
        if contract["status"] == "experimental":
            violations.append(ContractViolation(
                "E_BLOCK_NOT_IMPLEMENTED",
                f"{contract['displayName']} block '{data.get('name', node_id)}' is experimental: "
                "no verified hardware implementation is available. Build from supported primitives instead"
                + EXPERIMENTAL_ALTERNATIVES.get(kind, "") + ".",
                node_id, node_path=(*path, node_id),
            ))
        elif required_capability and not contract["implementation"].get(required_capability, False):
            capability_name = {
                "hardwareSimulation": "hardware simulation",
                "verilog": "Verilog generation",
            }.get(required_capability, required_capability)
            violations.append(ContractViolation(
                "E_BLOCK_CAPABILITY_UNAVAILABLE",
                f"{contract['displayName']} block '{data.get('name', node_id)}' does not provide "
                f"{capability_name}; add a verified hardware model or remove it from this run",
                node_id, node_path=(*path, node_id),
            ))
        # Subsystems may carry tool/user parameters; their behavior is the inner graph.
        if kind == "module":
            values, parameter_violations = {}, []
        else:
            values, parameter_violations = _validate_parameters(data, contract)
        violations.extend(ContractViolation(
            item.code, item.message, item.node_id, item.port_id, (*path, node_id)
        ) for item in parameter_violations)
        violations.extend(ContractViolation(
            item.code, item.message, item.node_id, item.port_id, (*path, node_id)
        ) for item in _validate_signals(kind, data, contract, values))
        latency = _resolve_timing_value(contract["timing"]["latency"], values)
        if kind == "trueDualRAM":
            try:
                inputs, outputs = data.get("inputPorts", []), data.get("outputPorts", [])
                if len(inputs) != 6 or len(outputs) != 3 or [p.get("id") for p in inputs[4:]] != ["we_a", "we_b"]:
                    raise ValueError("True-dual RAM requires address/data A, address/data B, we_a/we_b and data A/data B/collision outputs")
                words = resolve_ram_image(_integer_list(values.get("words")), values.get("depth", 0))
                for parameter in ("modeA", "modeB"):
                    width, signed_data = ram_storage_format(outputs[0])
                    validate_ram_config(width=width, words=words,
                        signed_data=signed_data, mode=values.get(parameter))
                if any(p.get("signal") != outputs[0].get("signal") for p in [inputs[1], inputs[3], outputs[1]]):
                    raise ValueError("Both RAM write/read data formats must match exactly")
                for address in [inputs[0], inputs[2]]:
                    validate_ram_address(address, len(words))
                flag = outputs[2]
                if flag.get("signed") or flag.get("widthValue") != 1 or flag.get("dataType", "int") != "int" or flag.get("fractionBits", 0):
                    raise ValueError("RAM collision output must be an unsigned one-bit integer")
            except (ValueError, TypeError) as error:
                violations.append(ContractViolation("E_RAM_CONTRACT", str(error), node_id, node_path=(*path, node_id)))
        if kind in {"ram", "simpleDualRAM", "dualRAM"}:
            try:
                inputs, outputs = data.get("inputPorts", []), data.get("outputPorts", [])
                dual = kind != "ram"
                if len(inputs) != (4 if dual else 3) or len(outputs) != (2 if kind == "dualRAM" else 1) or inputs[-1].get("id") != "we":
                    raise ValueError("RAM requires write address/data, optional read address, we, read output and (dualRAM only) writer readback")
                address, write = inputs[:2]
                addresses = [address, inputs[2]] if dual else [address]
                output = outputs[0]
                if any(p.get("signed") or p.get("dataType", "int") != "int" or p.get("fractionBits", 0) for p in addresses):
                    raise ValueError("RAM address must be an unsigned integer")
                if any(write.get("signal") != port.get("signal") for port in outputs):
                    raise ValueError("RAM write/read data formats must match exactly")
                words = resolve_ram_image(_integer_list(values.get("words")), values.get("depth", 0))
                width, signed_data = ram_storage_format(output)
                validate_ram_config(width=width, words=words,
                                    signed_data=signed_data, mode=values.get("mode"))
                for address in addresses:
                    validate_ram_address(address, len(words))
            except (ValueError, TypeError) as error:
                violations.append(ContractViolation("E_RAM_CONTRACT", str(error), node_id, node_path=(*path, node_id)))
        if kind == "rom":
            try:
                inputs = [p for p in data.get("inputPorts", []) if p.get("id") != "enable"]  # optional clock enable
                outputs = data.get("outputPorts", [])
                if len(inputs) != 1 or len(outputs) != 1:
                    raise ValueError("ROM requires exactly one address input and one data output")
                address, output = inputs[0], outputs[0]
                if address.get("signed") or address.get("dataType", "int") != "int" or address.get("fractionBits", 0):
                    raise ValueError("ROM address must be an unsigned integer")
                words = _integer_list(values.get("words"))
                validate_rom_image(width=output.get("widthValue"), words=words, signed_data=output.get("signed", False))
                if address.get("widthValue") != max(1, (len(words)-1).bit_length()):
                    raise ValueError("ROM address width must equal max(1, ceil(log2(word count)))")
            except (ValueError, TypeError) as error:
                violations.append(ContractViolation("E_ROM_CONTRACT", str(error), node_id, node_path=(*path, node_id)))
        routing_error = validate_signal_routing(data) if kind != "module" else None
        if routing_error:
            violations.append(ContractViolation(
                "E_SIGNAL_ROUTING_CONTRACT", routing_error, node_id, node_path=(*path, node_id),
            ))
        initiation_interval = _resolve_timing_value(contract["timing"]["initiationInterval"], values)
        data["blockContract"] = {"formatVersion": 1, "kind": kind, "status": contract["status"]}
        data["timing"] = {
            "latency": latency,
            "latencyKind": contract["timing"]["latency"]["kind"],
            "initiationInterval": initiation_interval,
            "initiationIntervalKind": contract["timing"]["initiationInterval"]["kind"],
        }
        if kind not in {"inPort", "outPort", "module"}:
            data["combinatorial"] = latency == 0
        nested = data.get("graph")
        if isinstance(nested, dict) and isinstance(nested.get("nodes"), list):
            violations.extend(annotate_and_validate_block_contracts(
                nested["nodes"], (*path, node_id), required_capability
            ))
        data.pop("_nodeId", None)
    return violations


def parameter_value(data: dict, parameter: str) -> Any:
    """Return a primitive's parameter, or the catalog default when the graph omits it."""
    kind, contract = _kind_and_contract(data)
    if contract is None or parameter not in contract["parameters"]:
        raise KeyError(f"Block {kind!r} does not declare parameter {parameter!r}")
    default = contract["parameters"][parameter].get("default")
    return next((item.get("value") for item in data.get("params", []) if item.get("id") == parameter), default)


def resolved_block_latency(data: dict) -> int | None:
    kind, contract = _kind_and_contract(data)
    if contract is None or kind == "module":
        return None
    spec = contract["timing"]["latency"]
    if spec["kind"] == "fixed":
        return spec["value"]
    if spec["kind"] == "parameter":
        value = parameter_value(data, spec["parameter"])
        return value if type(value) is int else None
    return None


def block_breaks_combinational_path(data: dict) -> bool:
    latency = resolved_block_latency(data)
    return latency is not None and latency > 0


def block_requires_clock(data: dict) -> bool:
    kind, contract = _kind_and_contract(data)
    if kind == "module":
        graph = data.get("graph", {})
        return any(block_requires_clock(node.get("data", {})) for node in graph.get("nodes", []))
    if contract is None:
        return not data.get("combinatorial", True)
    return block_breaks_combinational_path(data) or contract["status"] == "external"

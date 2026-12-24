"""Declarative block capability, parameter, signal, and timing contracts."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from functools import lru_cache
import json
import os
from pathlib import Path
from typing import Any
from flow_compiler.fir_configuration import resolve_fir_coefficients
from flow_compiler.signals import fmt, port_format
from flow_compiler.memory_format import check_memory, integer_list, validate_rom_image
from flow_compiler.type_checks import type_errors


def schema_path(name: str) -> Path:
    """An installed package carries its own copy. A checkout and the desktop app share one with the editor."""
    here = Path(__file__).resolve()
    if os.environ.get("FLOW_SCHEMA_DIR"):
        return Path(os.environ["FLOW_SCHEMA_DIR"]) / name
    packaged = here.with_name(name)
    return packaged if packaged.exists() else here.parents[3] / "schemas" / name


CATALOG_PATH = schema_path("block-contracts.v1.json")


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


def is_submodule(data: dict) -> bool:
    """Whether a block becomes a module of its own in the exported Verilog, although it holds no graph."""
    contract = get_block_contract_catalog()["blocks"].get(data.get("id"))
    return bool(contract and contract["implementation"].get("submodule"))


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


def _validate_parameters(data: dict, contract: dict) -> tuple[dict[str, Any], list[ContractViolation]]:
    node_id = str(data["_nodeId"])
    values, violations = _parameter_values(data, contract)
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
            "integerList": integer_list(value) is not None,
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
            parsed = integer_list(value) or []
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
        if relation == "firCoefficients":
            try:
                resolve_fir_coefficients(data.get("params", []))
            except ValueError as error:
                violations.append(ContractViolation("E_BLOCK_PARAMETER_RELATION", str(error), node_id))
        if relation == "bitSliceBounds" and all(type(values.get(k)) is int for k in ("lo", "hi")):
            input_ports = data.get("inputPorts", [])
            input_width = port_format(input_ports[0]).width if input_ports else None
            if values["lo"] > values["hi"] or input_width is not None and values["hi"] >= input_width:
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


def _input_factors(data: dict, rule: str, values: dict[str, Any]) -> tuple[int, ...]:
    """The constants that a block multiplies its input by. Invalid parameters are reported elsewhere."""
    if rule == "integer_gain":
        return (values["gain"],) if type(values.get("gain")) is int else ()
    if rule == "fir_declared_output":
        try:
            return tuple(resolve_fir_coefficients(data.get("params", []))[0])
        except ValueError:
            return ()
    return (1,) if rule == "accumulate" else ()


def _validate_signals(data: dict, contract: dict, values: dict[str, Any]) -> list[ContractViolation]:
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
    rule = contract["inferenceRule"]
    inputs = [p for p in data.get("inputPorts", []) if p["id"] not in controls]
    violations.extend(ContractViolation(code, message, node_id, port_id) for code, message, port_id in
                      type_errors(contract, values, inputs, data.get("outputPorts", []),
                                  _input_factors(data, rule, values)))
    if rule == "mux" and type(values.get("numInputs")) is int:
        needed = max(1, (values["numInputs"] - 1).bit_length())
        selector = next((port for port in data.get("inputPorts", []) if port.get("id") == "sel"), None)
        if selector and port_format(selector).width < needed:
            violations.append(ContractViolation(
                "E_BLOCK_SELECTOR_WIDTH",
                f"{contract['displayName']} selector 'sel' has {port_format(selector).width} bit(s), but choosing between "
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
                + (f" (or use the {contract['alternative']})" if "alternative" in contract else "") + ".",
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
        ) for item in _validate_signals(data, contract, values))
        latency = _resolve_timing_value(contract["timing"]["latency"], values)
        if "memory" in contract:
            try:
                check_memory(contract, values, data.get("inputPorts", []), data.get("outputPorts", []))
            except (ValueError, TypeError) as error:
                violations.append(ContractViolation("E_RAM_CONTRACT", str(error), node_id, node_path=(*path, node_id)))
        if kind == "rom" and (len(data.get("inputPorts", [])), len(data.get("outputPorts", []))) in ((1, 1), (2, 1)):
            try:
                inputs = [p for p in data.get("inputPorts", []) if p.get("id") != "enable"]  # optional clock enable
                outputs = data.get("outputPorts", [])
                if len(inputs) != 1:
                    raise ValueError("ROM requires exactly one address input and one data output")
                address, output = inputs[0], outputs[0]
                address_width, form = port_format(address).width, port_format(output)
                if port_format(address) != fmt(address_width, signed=False):
                    raise ValueError("ROM address must be an unsigned integer")
                words = integer_list(values.get("words"))
                validate_rom_image(width=form.width, words=words, signed_data=form.signed)
                if address_width != max(1, (len(words)-1).bit_length()):
                    raise ValueError("ROM address width must equal max(1, ceil(log2(word count)))")
            except (ValueError, TypeError) as error:
                violations.append(ContractViolation("E_ROM_CONTRACT", str(error), node_id, node_path=(*path, node_id)))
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

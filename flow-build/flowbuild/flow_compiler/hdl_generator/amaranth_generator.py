"""
Generates an Amaranth HDL Python module from a TModuleConfig JSON dict.

The generated file:
  - Is a valid Python module defining an Elaboratable class
  - Can be run directly: `python my_module.py verilog|rtlil`
  - Can be imported and simulated using amaranth.sim.Simulator
"""

import json
import re
from flow_compiler.block_contracts import get_block_contract_catalog

from ..graph_utils import (
    sanitize_identifier,
    subsystem_identifier,
    to_class_name,
    GraphIndex,
    WireNames,
    inport_signal_name,
    wire_labels,
    topological_sort,
    amaranth_shape,
    expand_port,
    has_sequential_blocks,
)
from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_compiler.signals import port_format, with_format
from flow_compiler.memory_format import validate_ram_config, validate_rom_image
from .lowerings import lowering_of

_PORT_IDS = {"inPort", "outPort"}


def _child_outputs(nodes: list) -> WireNames:
    """Bind child output pins once, independently of the number of downstream wires."""
    result = {}
    for node in nodes:
        if not _is_submodule_node(node):
            continue
        nid = node["id"]
        inst = subsystem_identifier(nid)
        data = node["data"]
        outputs = data.get("outputPorts", [])
        attrs = _inner_output_signal_names(data["graph"]["nodes"], outputs)
        handles = (physical["handleId"] for port in outputs for physical in expand_port(port))
        for handle, attr in zip(handles, attrs, strict=True):
            result[nid, handle] = f"{inst}.{attr}"
    return result


def _is_submodule_node(node: dict) -> bool:
    """
    Returns True if this node represents a hierarchical submodule
    (i.e. it has an embedded graph in node["data"]["graph"]).
    This covers both old-style 'module' block IDs and subsystem_* IDs.
    """
    return bool(node["data"].get("graph"))


def _node_class_name(node: dict) -> str:
    """
    Compiler-assigned class name derived from the complete instance path.
    """
    return node["_hdl_class_name"]


def _submodule_config_from_node(node: dict) -> dict:
    """
    Reconstruct a minimal module_config dict from a submodule node's data,
    suitable for passing to _generate_single_class().
    """
    data = node["data"]
    return {
        "name": data.get("name", f"Sub_{sanitize_identifier(node['id'])}"),
        "graph": data["graph"],
    }


def _boundary_ports(inner_nodes: list, outer_ports: list, collection: str):
    """Resolve validated persistent references in outer-port order."""
    ports = {(node["id"], port["id"]): (node, port)
             for node in inner_nodes for port in node["data"].get(collection, [])}
    for outer in outer_ports:
        ref = outer["boundaryRef"]
        yield ports[ref["nodeId"], ref["portId"]]


def _inner_input_signal_names(inner_nodes: list, inner_edges: list, outer_ports: list) -> list[str]:
    """
    Returns, in order, the attribute names of all input port signals declared
    by the generated inner class — one entry per expanded physical handle.

    Mirrors the __init__ inPort loop in _generate_single_class():
      inPort nodes → nets[node["id"], handle_id]
    """
    labels = wire_labels(inner_edges)
    names = []
    for node, port in _boundary_ports(inner_nodes, outer_ports, "outputPorts"):
        for expanded in expand_port(port):
            names.append(inport_signal_name(node, port, expanded["handleId"], labels))
    return names


def _inner_output_signal_names(inner_nodes: list, outer_ports: list) -> list[str]:
    """
    Returns, in order, the attribute names of all output port signals declared
    by the generated inner class.

    Mirrors the __init__ outPort loop in _generate_single_class():
      outPort nodes → sanitize_identifier(node["data"]["name"]) + suffix
    """
    names = []
    for node, port in _boundary_ports(inner_nodes, outer_ports, "inputPorts"):
        node_name = sanitize_identifier(node["data"].get("name", node["id"]))
        for expanded in expand_port(port):
            handle_id = expanded["handleId"]
            suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
            names.append(node_name + suffix)
    return names


def _declare_submodule(node, simulation_mode):
    """Instantiate every child before wiring, including feedback between siblings."""
    nid = node["id"]
    inst = subsystem_identifier(nid)
    sequential = has_sequential_blocks(node["data"]["graph"]["nodes"])
    constructor = "create_domain=False" if sequential else ""
    lines = [f"{inst} = {_node_class_name(node)}({constructor})", f"m.submodules.{inst} = {inst}"]
    if sequential:
        lines.append(f"m.d.comb += {inst}.rst.eq(self.rst)")
    if simulation_mode:
        lines.append(f'self._sub_sigs.append(({repr(inst + ".")}, {inst}))')
        lines.append(f'{inst}._graph_node_id = {nid!r}')
        lines.append(f'{inst}._graph_node_name = {node["data"].get("name", nid)!r}')
    return lines


def _wire_submodule(node, signal_map):
    nid = node["id"]
    inst = subsystem_identifier(nid)
    graph = node["data"]["graph"]
    inputs = node["data"].get("inputPorts", [])
    attrs = _inner_input_signal_names(graph["nodes"], graph["edges"], inputs)
    handles = [expanded["handleId"] for port in inputs for expanded in expand_port(port)]
    return [f"m.d.comb += {inst}.{attr}.eq({signal_map[nid, handle]})"
            for handle, attr in zip(handles, attrs, strict=True)]


# ---------------------------------------------------------------------------
# Submodule class collection (depth-first, deduplication by class name)
# ---------------------------------------------------------------------------

def _collect_submodule_classes(
    nodes: list,
    simulation_mode: bool,
    class_registry: dict,         # class_name -> source_lines (ordered insertion)
    extra_files_out: list,
) -> None:
    """
    Walk all nodes depth-first.  For every node that has an embedded graph
    (i.e. is a submodule), recursively generate its class and prepend it to
    class_registry so that dependencies are always defined before their users.

    class_registry is an ordered dict mapping class_name -> list[str] of lines.
    It accumulates across recursive calls; duplicate class names are skipped.
    """
    for node in nodes:
        if not _is_submodule_node(node):
            continue

        sub_config = _submodule_config_from_node(node)
        sub_class_name = _node_class_name(node)  # unique per node — avoids collision on same display name

        if sub_class_name in class_registry:
            continue  # already generated (same node id seen twice — shouldn't happen)

        # Recurse into children first (depth-first)
        inner_nodes = sub_config["graph"].get("nodes", [])
        _collect_submodule_classes(inner_nodes, simulation_mode, class_registry, extra_files_out)

        # Generate this submodule's class body using the unique class name
        class_lines, sub_extra = _generate_single_class(sub_config, simulation_mode, class_name_override=sub_class_name)
        class_registry[sub_class_name] = class_lines
        extra_files_out.extend(sub_extra)


# ---------------------------------------------------------------------------
# Single-class generator (the original generate_amaranth logic, extracted)
# ---------------------------------------------------------------------------

def _generate_single_class(
    module_config: dict,
    simulation_mode: bool,
    class_name_override: str | None = None,
) -> tuple[list[str], list[dict]]:
    """
    Generates the lines for one Amaranth Elaboratable class from module_config.
    Returns (lines: list[str], extra_files: list[dict]).
    Does NOT emit imports or the __main__ block — those belong only in the
    top-level output file.
    class_name_override lets callers (e.g. _collect_submodule_classes) supply a
    pre-computed unique class name instead of deriving it from the display name.
    """
    nodes = module_config["graph"]["nodes"]
    edges = module_config["graph"]["edges"]
    raw_name = module_config.get("name", "flow_module")
    class_name = class_name_override or (to_class_name(raw_name) or "FlowModule")
    is_sequential_class = has_sequential_blocks(nodes)

    scope = GraphIndex(nodes, edges)
    signal_map = scope.signal_map(_child_outputs(nodes))
    readable_names = scope.aliases
    nets = scope.output_names

    in_port_nodes = [n for n in nodes if n["data"]["id"] == "inPort"]
    out_port_nodes = [n for n in nodes if n["data"]["id"] == "outPort"]

    sorted_ids = topological_sort(nodes, edges)
    boundary_ids = {n["id"] for n in in_port_nodes + out_port_nodes}
    internal_sorted = [scope.nodes[nid] for nid in sorted_ids if nid not in boundary_ids]

    extra_files: list[dict] = []
    L = []  # output lines

    # -----------------------------------------------------------------------
    # Class header + __init__
    # -----------------------------------------------------------------------
    L += [
        f"class {class_name}(Elaboratable):",
        "    def __init__(self, *, create_domain=True):",
    ]

    if simulation_mode:
        L.append("        self._sigs = {}")
        L.append("        self._state_sigs = {}")
        L.append("        self._memories = {}")
        L.append("        self._fault_sigs = {}")
        L.append("        self._assertions = {}")
    if is_sequential_class:
        L.append('        self._create_domain = create_domain')
        L.append('        self.rst = Signal(name="rst")')
        if simulation_mode:
            L.append('        self._sigs["rst"] = self.rst')

    def origin(node):
        # Only export needs provenance. Use IDs so duplicate display names are safe.
        return "        # flow-origin " + json.dumps(node["_flow_path"], ensure_ascii=True)

    if not (simulation_mode or is_sequential_class or in_port_nodes or out_port_nodes):
        L.append("        pass")

    # __init__: declare input port signals
    if in_port_nodes:
        L.append("        # Inputs")
    for node in in_port_nodes:
        if not simulation_mode:
            L.append(origin(node))
        for port in node["data"].get("outputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                sig = nets[node["id"], handle_id]
                shape = amaranth_shape(port)
                L.append(f'        self.{sig} = Signal({shape}, name="{sig}")')

    # __init__: declare output port signals
    if out_port_nodes:
        L.append("        # Outputs")
    for node in out_port_nodes:
        if not simulation_mode:
            L.append(origin(node))
        node_name = sanitize_identifier(node["data"].get("name", node["id"]))
        for port in node["data"].get("inputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                # Validated IR guarantees identical formats on both ends of the wire.
                shape = amaranth_shape(port)
                suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
                out_sig = node_name + suffix
                L.append(f'        self.{out_sig} = Signal({shape}, name="{out_sig}")')
                if simulation_mode:
                    L.append(f'        self._sigs["{out_sig}"] = self.{out_sig}')

    if not simulation_mode:
        L.append("        # flow-origin []")
    # ports() helper
    all_port_attrs = []
    for node in in_port_nodes:
        for port in node["data"].get("outputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                port_name = nets[node["id"], handle_id]
                all_port_attrs.append(f"self.{port_name}")
    for node in out_port_nodes:
        node_name = sanitize_identifier(node["data"].get("name", node["id"]))
        for port in node["data"].get("inputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
                all_port_attrs.append(f"self.{node_name + suffix}")
    if is_sequential_class:
        all_port_attrs.append('ClockSignal("sync")')
        all_port_attrs.append("self.rst")

    if simulation_mode:
        L.append("        # Expose all port signals for simulation")
        L.append("        self._sigs.update({n: s for n, s in vars(self).items() if isinstance(s, Signal)})")
        L.append("        self._sub_sigs = []  # list of (prefix, child_inst) for late merge after elaboration")

    L += [
        "",
        "    def ports(self):",
        f"        return [{', '.join(all_port_attrs)}]",
        "",
        "    def elaborate(self, platform):",
        "        m = Module()",
        "",
    ]
    if is_sequential_class:
        L += [
            "        # Reset is an explicit port; suppress the domain's implicit reset port",
            "        if self._create_domain:",
            "            m.domains.sync = ClockDomain(\"sync\", reset_less=True)",
            "",
        ]
    # elaborate: declare internal signals
    internal_decls = []
    for node in internal_sorted:
        if not simulation_mode:
            internal_decls.append(origin(node))
        if _is_submodule_node(node):
            internal_decls.extend("        " + line for line in _declare_submodule(node, simulation_mode))
            continue
        starts_at = lowering_of(node["data"]["id"]).reset_value
        reset_value = starts_at(node) if starts_at else 0
        for port in node["data"].get("outputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                sig = nets[node["id"], handle_id]
                shape = amaranth_shape(port)
                alias = readable_names[(node["id"], "output", handle_id)]
                hdl_name = sig if (node["id"], port["id"]) in scope.labels else alias
                internal_decls.append(f"        {sig} = Signal({shape}, init={int(reset_value)}, name={hdl_name!r})")
                if simulation_mode:
                    internal_decls.append(f"        self._sigs[\"{sig}\"] = {sig}")
                    internal_decls.append(f"        self._sigs[{alias!r}] = {sig}")
    if internal_decls:
        L.append("        # Internal signals")
        L.extend(internal_decls)
        L.append("")

    # elaborate: logic in topological order
    for node in internal_sorted:
        if not simulation_mode:
            L.append(origin(node))
        block_id = node["data"]["id"]
        block_name = " ".join(node["data"].get("name", block_id).splitlines())

        if _is_submodule_node(node):
            L.append(f"        # {block_name} (submodule)")
            L.extend("        " + line for line in _wire_submodule(node, signal_map))
            L.append("")
            continue

        lowering = lowering_of(block_id)
        extra_files.extend(lowering.files(node) if lowering.files else [])
        inputs, outputs = node["data"].get("inputPorts", []), node["data"].get("outputPorts", [])
        has_complex = any(port_format(port).complex for port in inputs + outputs)
        count = max((len(expand_port(port)) for port in inputs + outputs), default=1)
        note = ""
        if lowering.whole or count == 1 and not has_complex:
            lines = lowering.lines(node, signal_map, nets, simulation_mode)
        elif has_complex and lowering.complex_form:
            note = " — complex"
            lines = lowering.complex_form(node, signal_map, nets)
        else:
            note = " — complex" if has_complex else f" — {count} lane(s)"
            controls = get_block_contract_catalog()["blocks"][block_id]["interface"]["controlInputs"]

            def component(port, index):
                # Only a declared scalar control reaches every component.
                if port["id"] in controls:
                    return port
                expanded = expand_port(port)
                if len(expanded) != count:
                    raise ValueError(f"{block_name}: incompatible lane count or complexity")
                handle = expanded[index]["handleId"]
                return {**with_format(port, complex=False, lanes=1), "id": handle, "name": handle}

            lines = []
            for index in range(count):
                part = {**node, "_component": f"_{index}", "data": {
                    **node["data"], "inputPorts": [component(port, index) for port in inputs],
                    "outputPorts": [component(port, index) for port in outputs]}}
                lines += lowering.lines(part, signal_map, nets, simulation_mode)
        L.append(f"        # {block_name} ({block_id}){note}")
        L.extend(f"        {line}" for line in lines)
        L.append("")

    # Named input observation wires use the actual HDL driver, never a shadow model.
    for node in internal_sorted:
        if not simulation_mode:
            L.append(origin(node))
        if _is_submodule_node(node):
            continue
        for port in node["data"].get("inputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                alias = readable_names[(node["id"], "input", handle_id)]
                shape = amaranth_shape(port)
                driver = signal_map.get((node["id"], handle_id), "0")
                if simulation_mode:
                    # Record the same typed wire so wide/complex samples remain exact.
                    L.extend([
                        f"        self._sigs[{alias!r}] = Signal({shape}, name={alias!r})",
                        f"        m.d.comb += self._sigs[{alias!r}].eq({driver})",
                    ])
                else:
                    L.append(f"        m.d.comb += Signal({shape}, name={alias!r}).eq({driver})")

    # elaborate: output assignments
    if out_port_nodes:
        L.append("        # Output assignments")
    for node in out_port_nodes:
        if not simulation_mode:
            L.append(origin(node))
        node_name = sanitize_identifier(node["data"].get("name", node["id"]))
        for port in node["data"].get("inputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                drv = signal_map.get((node["id"], handle_id), "0")
                suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
                out_sig = node_name + suffix
                L.append(f"        m.d.comb += self.{out_sig}.eq({drv})")

    if not simulation_mode:
        L.append("        # flow-origin []")
    L.append("")
    if is_sequential_class:
        L += [
            "        # Insert synchronous reset muxes driven by the explicit reset port",
            "        return ResetInserter({\"sync\": self.rst})(m)",
        ]
    else:
        L.append("        return m")
    L.append("")

    return L, extra_files


# ---------------------------------------------------------------------------
# Main generator
# ---------------------------------------------------------------------------

def _scoped_nodes(nodes, instances, path=(), ids=()):
    """Annotate shallow node copies. Never mutate a validated IR shared with other consumers."""
    scoped = []
    for original in nodes:
        node = {**original, "_flow_path": (*ids, original["id"])}
        if _is_submodule_node(node):
            child_path = (*path, subsystem_identifier(node["id"]))
            node["_hdl_class_name"] = "FlowSub_" + "__".join(child_path)
            instances[".".join(child_path)] = _node_class_name(node)
            graph = node["data"]["graph"]
            children = _scoped_nodes(graph["nodes"], instances, child_path, node["_flow_path"])
            node["data"] = {**node["data"], "graph": {**graph, "nodes": children}}
        scoped.append(node)
    return scoped


def generate_amaranth(
    module_config: dict,
    simulation_mode: bool = False,
) -> tuple[str, list[dict], dict[str, list[str]], dict[str, str]]:
    """
    Returns (amaranth_source, extra_files, class_registry, inst_class_map).

    amaranth_source  — complete Python source with all classes (submodules first,
                       then top-level); suitable for simulation and import.
    extra_files      — blackbox HDL files that must be compiled alongside.
    class_registry   — ordered dict mapping class_name -> body lines for each
                       submodule class (excluding the top-level).
    inst_class_map   — maps encoded dot-separated instance paths to class names;
                       used to partition one Verilog conversion into separate files.

    Raises ValueError on graph cycles.
    """
    module_config, _ = normalize_and_validate_ir(
        module_config,
        required_capability="hardwareSimulation" if simulation_mode else None,
    )
    return generate_validated_amaranth(module_config, simulation_mode)


def generate_validated_amaranth(
    module_config: dict,
    simulation_mode: bool = False,
) -> tuple[str, list[dict], dict[str, list[str]], dict[str, str]]:
    """Lower the output of normalize_and_validate_ir for the requested capability."""
    inst_class_map: dict[str, str] = {}
    graph = module_config["graph"]
    nodes = _scoped_nodes(graph["nodes"], inst_class_map)
    module_config = {**module_config, "graph": {**graph, "nodes": nodes}}
    raw_name = module_config.get("name", "flow_module")
    class_name = to_class_name(raw_name) or "FlowModule"

    extra_files: list[dict] = []

    # -----------------------------------------------------------------------
    # Collect all submodule class definitions (depth-first)
    # class_registry preserves insertion order (Python 3.7+)
    # -----------------------------------------------------------------------
    class_registry: dict[str, list[str]] = {}
    _collect_submodule_classes(nodes, simulation_mode, class_registry, extra_files)

    # -----------------------------------------------------------------------
    # Generate the top-level class
    # -----------------------------------------------------------------------
    top_lines, top_extra = _generate_single_class(module_config, simulation_mode)
    extra_files.extend(top_extra)

    # -----------------------------------------------------------------------
    # Assemble combined source file (all classes + __main__)
    # -----------------------------------------------------------------------
    HEADER = [
        "from amaranth import *",
        "from amaranth.hdl import signed, unsigned",
        "",
        "",
    ]

    L: list[str] = [
        "# Generated by flow — do not edit",
        # The second line can be interpreted as a Python encoding directive.
        "# Module: " + re.sub(r"coding[:=]", "coding ", " ".join(raw_name.splitlines())),
        "",
        *HEADER,
    ]

    # Submodule classes first (dependencies before users)
    if any(any(kernel in line for kernel in ("_FlowROMKernel(", "_FlowRAMKernel(", "_FlowSimpleDualRAMKernel(", "_FlowDualRAMKernel(", "_FlowTrueDualRAMKernel(")) for lines in [top_lines, *class_registry.values()] for line in lines):
        import inspect
        from .memory_primitives import SynchronousROM, SinglePortRAM, SimpleDualPortRAM, DualPortRAM, TrueDualPortRAM
        L.extend(["from amaranth.lib.memory import Memory as _FlowMemory", "",
                  inspect.getsource(validate_rom_image),
                  inspect.getsource(SynchronousROM).replace("class SynchronousROM(", "class _FlowROMKernel(").replace("Memory(shape=", "_FlowMemory(shape="),
                  inspect.getsource(validate_ram_config),
                  inspect.getsource(SinglePortRAM).replace("class SinglePortRAM(", "class _FlowRAMKernel(").replace("Memory(shape=", "_FlowMemory(shape="),
                  inspect.getsource(SimpleDualPortRAM).replace("class SimpleDualPortRAM(SinglePortRAM)", "class _FlowSimpleDualRAMKernel(_FlowRAMKernel)"),
                  inspect.getsource(DualPortRAM).replace("class DualPortRAM(SimpleDualPortRAM)", "class _FlowDualRAMKernel(_FlowSimpleDualRAMKernel)"),
                  inspect.getsource(TrueDualPortRAM).replace("class TrueDualPortRAM(", "class _FlowTrueDualRAMKernel(").replace("Memory(shape=", "_FlowMemory(shape=")])
    for sub_lines in class_registry.values():
        L.extend(sub_lines)
        L.append("")

    # Top-level class
    L.extend(top_lines)

    # __main__ entry point
    L += [
        "",
        'if __name__ == "__main__":',
        "    import sys",
        f"    dut = {class_name}()",
        "    target = sys.argv[1] if len(sys.argv) > 1 else 'verilog'",
        "    if target == 'verilog':",
        "        from amaranth.back.verilog import convert",
        "        print(convert(dut, ports=dut.ports()))",
        "    elif target == 'rtlil':",
        "        from amaranth.back.rtlil import convert",
        "        print(convert(dut, ports=dut.ports()))",
        "    else:",
        "        sys.exit(f'Unsupported target {target!r}. Use verilog or rtlil.')",
    ]

    return "\n".join(L), extra_files, class_registry, inst_class_map

"""Typed hardware operations: they state what the generated hardware does, exactly enough to change it."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from amaranth import Cat, Const, Mux, Signal, signed, unsigned  # noqa: F401  Names that the printed expressions use.
from app import internal_client  # noqa: F401  The application loads first, as in production.
from flow_compiler.block_contracts import get_block_contract_catalog
from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.hardware import (Assign, Check, Constant, External, Lookup, Memory, Net, Operation, Register, Select, Shape,
                                    compare, constant, mux, select, walk)
from flow_compiler.hdl_generator import design_hardware
from flow_compiler.hdl_generator.amaranth_printer import text
from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_compiler.signals import fmt
from flow_compiler.simulation import simulate_batch
from flow_compiler.verilog import generate_files

BLOCKS = get_block_contract_catalog()["blocks"]


def load():
    cases = dict(json.loads(subprocess.check_output(["node", str(ROOT / "scripts/primitive_cases.mjs")], text=True)))
    for path in sorted((ROOT / "flow-hdl/public").glob("*/*.json")):
        if path.parent.name in ("coreModules", "ip"):
            cases[path.stem] = json.loads(path.read_text(encoding="utf-8"))
    for name, options in (("plain", {}), ("controlled", {"useClockEnable": True, "useLocalReset": True})):
        graph = GraphBuilder(name, "", "")
        x, bit = graph.node("x", "inPort", [], fmt(8)), fmt(1, signed=False)
        controls = [graph.node(pin, "inPort", [], bit) for pin in ("enable", "reset") if options]
        filtered = graph.node("filter", "fir", [x, *controls], fmt(16), input_names=["din_0", "enable", "reset"], params={
            "coefficients": "1,2,3,2,1", "tapCount": 5, "initialValue": 0, "useClockEnable": False, "useLocalReset": False, **options})
        # An ID that the generated code uses for something else.
        inside = graph.node("m", "blackbox", [filtered], fmt(16), params={"module_name": "vendor", "hdl_content": "", "hdl_language": "verilog"})
        graph.output(inside, "y")
        cases[f"fir_{name}"] = graph.module()
    return {name: normalize_and_validate_ir(module)[0] for name, module in cases.items()}


DESIGNS = load()


def leaves(module):
    """Each block that is not a subsystem or a port, by its path."""
    def visit(graph, path):
        for node in graph["nodes"]:
            here = (*path, node["id"])
            if node["data"].get("graph"):
                yield from visit(node["data"]["graph"], here)
            elif node["data"]["id"] not in ("inPort", "outPort"):
                yield here, node["data"]
    return dict(visit(module["graph"], ()))


def values(item):
    return [part for value in item.reads for part in walk(value)]


class EveryDesign(unittest.TestCase):
    """What a pass over the operations relies on, checked on every shipped design and every block."""

    @classmethod
    def setUpClass(cls):
        cls.hardware = {name: design_hardware(module) for name, module in DESIGNS.items()}

    def blocks(self):
        for name, module in DESIGNS.items():
            data = leaves(module)
            self.assertCountEqual([block.path for block in self.hardware[name]], data, name)
            for block in self.hardware[name]:
                yield f"{name}: {'/'.join(block.path)}", data[block.path], block

    def test_all_blocks_are_covered(self):
        seen = {data["id"] for _, data, _ in self.blocks()}
        needed = {kind for kind, entry in BLOCKS.items() if entry["status"] not in ("boundary", "hierarchy", "experimental")}
        self.assertEqual(needed - seen, set())

    def test_shapes_are_those_of_amaranth(self):
        """The printer relies on this. A pass uses the shape to size a new register."""
        checked = set()
        for name, _, block in self.blocks():
            for item in block.operations:
                for value in values(item):
                    if isinstance(value, Select) or value in checked:
                        continue
                    checked.add(value)
                    scope = {}
                    for index, net in enumerate(part for part in walk(value) if isinstance(part, Net)):
                        scope[net.name] = f"net_{index}"
                    # Names with dots belong to other modules, so give every net a plain name here.
                    renamed, signals = rename(value, scope), {}
                    for part in walk(value):
                        if isinstance(part, Net):
                            signals[scope[part.name]] = Signal((signed if part.shape.signed else unsigned)(part.shape.width))
                    shape = eval(text(renamed), globals(), signals).shape()
                    self.assertEqual((shape.width, shape.signed), tuple(value.shape), f"{name}: {text(value)}")
        self.assertGreater(len(checked), 1000)

    def test_every_signal_has_one_source(self):
        for name, _, block in self.blocks():
            written = [target.name for item in block.operations for target in item.writes]
            self.assertEqual(len(written), len(set(written)), name)
            self.assertLessEqual({net.name for net in block.outputs}, set(written), name)
            known = {net.name: net.shape for net in (*block.inputs, *block.outputs)}
            for item in block.operations:
                known.update((target.name, target.shape) for target in item.writes)
            for item in block.operations:
                for value in values(item):
                    if isinstance(value, Net) and value.name != "self.rst":
                        self.assertEqual(known.get(value.name), value.shape, f"{name}: {value.name}")

    def test_registers_agree_with_the_stated_latency(self):
        """The alignment analysis uses the catalog, and a pass would count registers. Both have to say the same."""
        counted = 0
        for name, data, block in self.blocks():
            latency = BLOCKS[data["id"]]["timing"]["latency"]
            if latency["kind"] not in ("fixed", "parameter"):
                continue
            params = {param["id"]: param["value"] for param in data.get("params", [])}
            stated = latency["value"] if latency["kind"] == "fixed" else \
                params.get(latency["parameter"], BLOCKS[data["id"]]["parameters"][latency["parameter"]].get("default"))
            controls = BLOCKS[data["id"]]["interface"]["controlInputs"].keys() & {"enable", "reset"} if stated else ()
            ids = [pin for pin in block.inputs if pin.name not in controls]
            for distance in distances(block, ids).values():
                self.assertEqual(distance, stated, name)
                counted += 1
        self.assertGreater(counted, 1000)

    def test_registers_state_their_controls(self):
        for name, data, block in self.blocks():
            params = {param["id"]: param["value"] for param in data.get("params", [])}
            for item in block.operations:
                if isinstance(item, Register):
                    self.assertEqual(item.enable is not None, bool(params.get("useClockEnable")), name)
                    self.assertEqual(item.reset is not None, bool(params.get("useLocalReset")), name)


def rename(value, names):
    """The same expression with other net names."""
    if isinstance(value, Net):
        return Net(value.shape, names[value.name])
    if isinstance(value, Constant):
        return value
    if isinstance(value, Operation):
        return Operation(value.shape, value.kind, tuple(rename(item, names) for item in value.inputs))
    return type(value)(value.shape, rename(value.source, names), value.start, value.stop)


def distances(block, starts):
    """The fewest registers from the inputs to each output that depends on them. The initial state does not count."""
    known = {net.name: 0 for net in starts}
    changed = True
    while changed:
        changed = False
        for item in block.operations:
            step = 1 if isinstance(item, Register) else item.latency if isinstance(item, Memory) else 0
            data = [item.value] if isinstance(item, Register) else item.reads
            found = [known[part.name] for value in data for part in walk(value) if isinstance(part, Net) and part.name in known]
            for target in item.writes if found else ():
                if known.get(target.name, 1 << 30) > min(found) + step:
                    known[target.name] = min(found) + step
                    changed = True
    return {net.name: known[net.name] for net in block.outputs if net.name in known}


class Names(unittest.TestCase):
    def test_a_wire_can_have_the_name_of_an_internal_signal(self):
        """Before 0.9, a wire label could take over a signal inside a block."""
        for label in ("late_dout_0_sr_0", "late_dout_0_sr_1", "late_dout_0_sr"):
            graph = GraphBuilder("names", "", "")
            word = fmt(8)
            x = graph.node("x", "inPort", [], word)
            other = graph.node("other", "negate", [x], fmt(9))
            late = graph.node("late", "delay", [x], word, params={"delay": 2, "initialValue": 0})
            graph.output(late, "y")
            graph.output(other, "z")
            module = graph.module()
            wire = next(edge for edge in module["graph"]["edges"] if edge["source"] == "other")
            wire["data"] = {"wireName": label}
            signals = simulate_batch({"module": module, "clocks": 4, "inputs": {"x": [1, 2, 3, 4]}})["signals"]
            self.assertEqual([int(value) for value in signals["y"]], [0, 1, 2, 3], label)
            self.assertEqual([int(value) for value in signals["z"]], [-1, -2, -3, -4], label)


    def test_an_external_module_can_have_any_id(self):
        """The ID of the black box is "m", like the variable of the module that holds it."""
        files = generate_files(DESIGNS["fir_plain"])
        self.assertRegex(files[1]["content"], r"(?m)^  vendor m__2 \(")


class Expressions(unittest.TestCase):
    def test_shapes(self):
        a, b = Net(Shape(8, True), "a"), Net(Shape(8), "b")
        for value, shape in ((a + a, (9, True)), (b + b, (9, False)), (a + b, (10, True)), (b - b, (9, True)), (a * b, (16, True)),
                             (-b, (9, True)), (a & b, (9, True)), (b << 4, (15, False)), (a >> 3, (8, True)), (b[2:5], (3, False)),
                             (constant(-4), (3, True)), (constant(0), (1, False)), (mux(b, a, b), (9, True)),
                             (compare("<", a, b), (1, False)), (select(b, [a, b]), (9, True))):
            self.assertEqual(tuple(value.shape), shape, value)
        with self.assertRaises(ValueError):
            compare("=", a, b)

    def test_text(self):
        a, b = Net(Shape(4), "a"), Net(Shape(4), "b")
        self.assertEqual(text((a + b) * 3), "(a + b) * Const(3, unsigned(2))")
        self.assertEqual(text(-(a >> b)[0:2]), "-(a >> b)[0:2]")
        self.assertEqual(text(mux(a, b.as_signed(), ~a)), "Mux(a, b.as_signed(), ~a)")

    def test_operations_are_values(self):
        a = Net(Shape(4), "a")
        self.assertEqual(a + 1, Net(Shape(4), "a") + 1)
        self.assertEqual(len({a + 1, a + 1, a + 2}), 2)
        for kind in (Assign, Register, Lookup, Memory, External, Check):
            self.assertTrue(kind.__dataclass_params__.frozen)


if __name__ == "__main__":
    unittest.main()

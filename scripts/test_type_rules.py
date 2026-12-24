"""The compiler and the editor state the same type rules, and the editor's graphs compile after any edit."""
import json
from pathlib import Path
import random
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from flow_compiler.block_contracts import get_block_contract_catalog
from flow_compiler.ir_schema import IRValidationError, normalize_and_validate_ir
from flow_compiler.type_inference import TypeInferenceError, accepts, infer_outputs, same_flow

BLOCKS = get_block_contract_catalog()["blocks"]
RULES = sorted({block["inferenceRule"] for block in BLOCKS.values()})
INPUTS = {"binary_add": 2, "binary_subtract": 2, "binary_multiply": 2, "bitwise_binary": 2, "compare": 2,
          "realImagToComplex": 2, "ram": 3, "trueDualRAM": 4, "mux": 3, "concatenate": 3, "lanePack": 3}
OUTPUTS = {"demux": 2, "explicit_quantize": 2, "trueDualRAM": 3, "complexToRealImag": 2, "laneUnpack": 2, "nco": 2}


def signal(rng, base=None):
    if base and rng.random() < 0.6:
        return base
    fixed = rng.random() < 0.6
    width = rng.choice([1, 2, 8, 16, rng.randint(1, 600)])
    scalar = {"kind": "integer", "signed": rng.random() < 0.5, "width": width}
    if fixed:
        scalar = {**scalar, "kind": "fixed", "fractionWidth": rng.choice([0, 1, 4, width, width + 3, -2])}
    if base and rng.random() < 0.7:
        return {**base, "type": {**base["type"], "scalar": scalar}}
    return {"type": {"scalar": scalar, "complexity": rng.choice(["real", "real", "complex"]), "shape": []},
            "timing": {"samplesPerCycle": rng.choice([1, 1, 2, 4])}}


def compiler_answer(case):
    try:
        outputs = infer_outputs(case["rule"], case["values"], case["inputs"], case["declared"], tuple(case["factors"]))
    except TypeInferenceError:
        return "error"
    return outputs and [[item.freedom, item.signal, same_flow(item, declared), accepts(item, declared)]
                        for item, declared in zip(outputs, case["declared"], strict=True)]


def rule_case(rng, rule):
    first = signal(rng)
    inputs = [first] + [signal(rng, first) for _ in range(INPUTS.get(rule, 1) - 1)]
    declared = [signal(rng, first) for _ in range(OUTPUTS.get(rule, 1))]
    lo = rng.randint(0, 9)
    case = {"rule": rule, "inputs": inputs, "declared": declared,
            "values": {"output_width": rng.randint(4, 32), "lo": lo, "hi": lo + rng.randint(0, 20)},
            "factors": [rng.choice([-3, 0, 0, 1, 5]) for _ in range(rng.randint(0, 3))]}
    answer = compiler_answer(case)
    if answer not in (None, "error") and rng.random() < 0.4:
        case["declared"] = [output[1] for output in answer]  # Random formats almost never agree by chance.
    return case


def random_graph(rng):
    """Blocks in a chain with random taps. Formats stay compatible, so every failure is a propagation error."""
    kinds = ["adder", "subtractor", "multiplier", "gain", "negate", "abs", "delay", "accumulator", "bitShiftLeft", "bitRotate",
             "logicalNot", "logicalAnd", "logicalXor", "mux2", "muxN", "demux2", "compare", "bitConcat", "quantize", "fir",
             "terminate", "bitSlice", "hold", "integrate"]
    blocks = [{"id": f"x{i}", "kind": "inPort", "params": {}} for i in range(3)]
    blocks.append({"id": "sel", "kind": "inPort", "params": {}})
    sources = [("x0", 0), ("x1", 0), ("x2", 0)]
    wires = []
    for index in range(rng.randint(2, 9)):
        kind, name = rng.choice(kinds), f"b{index}"
        if kind in ("hold", "integrate"):  # A register that keeps its value, or adds to it.
            source = rng.choice(sources)
            path = [name] + ([f"q{index}"] if kind == "integrate" else []) + [f"d{index}"]
            blocks += [{"id": block, "kind": block_kind, "params": {}} for block, block_kind in
                       zip(path, ["adder", "quantize", "delay"] if kind == "integrate" else ["mux2", "delay"], strict=True)]
            wires += [[*source, name, "din_0"], [path[-1], 0, name, "din_1"]]
            wires += [[a, 0, b, "din_0"] for a, b in zip(path, path[1:])]
            if kind == "hold":
                blocks.append({"id": f"s{index}", "kind": "constant", "params": {"value": 0}})
                wires.append([f"s{index}", 0, name, "sel"])
            else:
                sources.append((path[1], 1))
            sources.append((path[-1], 0))
            continue
        contract = BLOCKS[kind]
        params = {"gain": {"gain": rng.choice([-3, 2])}, "bitConcat": {"numInputs": 3}, "muxN": {"numInputs": 4}}.get(kind, {})
        blocks.append({"id": name, "kind": kind, "params": params})
        count = {"mux2": 2, "muxN": 4, "bitConcat": 3, "bitwise_binary": 2}.get(
            kind, INPUTS.get(contract["inferenceRule"], 1))
        # A selector needs one binary point, so tie its inputs together.
        shared = rng.choice(sources)
        inputs = [[*(shared if contract["inferenceRule"] == "mux" else rng.choice(sources)), name, f"din_{i}"]
                  for i in range(count)]
        if "sel" in contract["interface"]["controlInputs"]:
            blocks.append({"id": f"s{index}", "kind": "constant", "params": {"value": 0}})
            inputs.append([f"s{index}", 0, name, "sel"])
        wires += inputs
        # Integer formats only from here on would hide errors, but these blocks accept no complex or fixed input.
        outputs = {"terminate": 0, "demux2": 2, "quantize": 2}.get(kind, 1)
        sources += [(name, output) for output in range(outputs)]
    used = {(wire[0], wire[1]) for wire in wires}
    for index, (name, output) in enumerate(source for source in sources if source not in used):
        blocks.append({"id": f"y{index}", "kind": "outPort", "params": {}})
        wires.append([name, output, f"y{index}", "din_0"])
    blocks = [block for block in blocks if block["id"] != "sel"]
    selectors = [[block["id"], {"widthValue": 2 if any(b["id"] == "b" + block["id"][1:] and b["kind"] == "muxN" for b in blocks)
                                else 1, "signed": False}] for block in blocks if block["id"].startswith("s")]
    rng.shuffle(wires)  # A designer wires in any order.
    edits = [[f"x{rng.randint(0, 2)}", {"widthValue": rng.randint(2, 14), "signed": rng.random() < 0.5,
                                       "dataType": "fixed", "fractionBits": rng.randint(1, 6)}] for _ in range(rng.randint(1, 4))]
    lanes = 1 if any(block["kind"] == "fir" for block in blocks) else rng.choice([1, 2, 4])  # A FIR takes one lane.
    edits += [[f"x{i}", {"parallelization": lanes}] for i in range(3)]
    rng.shuffle(edits)
    for block in blocks:  # The low bit passes the high bit for a moment.
        if block["kind"] == "bitSlice":
            at = rng.randint(0, len(edits))
            edits[at:at] = [[block["id"], {name: value}, "params"] for name, value in (("lo", 9), ("hi", 0), ("lo", 0))]
    return {"blocks": blocks, "wires": wires, "edits": selectors + edits}


class TypeRules(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        rng = random.Random(71)
        cls.rules = [rule_case(rng, rule) for rule in RULES for _ in range(400)]
        cls.graphs = [random_graph(rng) for _ in range(400)]
        cls.editor = json.loads(subprocess.run(["node", ROOT / "scripts/type_cases.mjs"], check=True, encoding="utf-8",
            input=json.dumps({"rules": cls.rules, "graphs": cls.graphs}), stdout=subprocess.PIPE).stdout)

    def test_editor_and_compiler_agree_on_every_rule(self):
        outcomes = {}
        for case, editor in zip(self.rules, self.editor["rules"], strict=True):
            compiler = compiler_answer(case)
            self.assertEqual(editor, json.loads(json.dumps(compiler)), case)
            for *_, flow, accepted in ([] if compiler in (None, "error") else compiler):
                outcomes.setdefault(case["rule"], set()).add((flow, accepted))
        decided = {"boundary_source", "boundary_sink", "declared_output", "declared_ports", "rom", "sink",
                   "subsystem_boundary", "unsupported"}
        self.assertEqual(set(RULES) - set(outcomes), decided)
        for rule, seen in outcomes.items():
            self.assertTrue(any(all(item) for item in seen) and any(not all(item) for item in seen), rule)

    def test_edited_graphs_compile(self):
        for index, module in enumerate(self.editor["graphs"]):
            with self.subTest(index):
                try:
                    normalize_and_validate_ir(module)
                except IRValidationError as error:
                    self.fail(f"{error}\n{json.dumps(self.graphs[index])}")


if __name__ == "__main__":
    unittest.main()

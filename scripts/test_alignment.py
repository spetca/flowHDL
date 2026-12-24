"""Pipeline alignment analysis, checked against arrivals measured in simulation."""
import json
from pathlib import Path
import random
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from app import internal_client
from flow_compiler.alignment import INTENT_KEY, accepted_offsets, analyze_alignment
from flow_compiler.dsp_graphs import GraphBuilder, fmt
from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_compiler.simulation import simulate_batch

SHIPPED = ROOT / "flow-hdl/public/coreModules"


def analyze(design, accepted=None):
    module, _ = normalize_and_validate_ir(design.module() if isinstance(design, GraphBuilder) else design)
    result = analyze_alignment(module, accepted)
    return {"/".join(item["node_path"]): item for item in result["blocks"]}, result["paths"]


def late(item):
    return {offset["port_id"]: offset["amount"] for offset in item["offsets"]}


def shipped(name):
    return json.loads((SHIPPED / f"{name}.json").read_text(encoding="utf-8"))


def builder(*inputs, **formats):
    graph = GraphBuilder("alignment", "", "")
    return graph, [graph.node(name, "inPort", [], formats.get(name, fmt(8))) for name in inputs]


def wrap(graph, name):
    """Put a whole design into one subsystem of a new design."""
    def ports(kind, collection):
        return [{**node["data"][collection][0], "id": node["id"], "name": node["id"],
                 "boundaryRef": {"nodeId": node["id"], "portId": node["data"][collection][0]["id"]}}
                for node in graph.nodes if node["data"]["id"] == kind]

    outer = GraphBuilder("outer", "", "")
    inputs, outputs = ports("inPort", "outputPorts"), ports("outPort", "inputPorts")
    outer.nodes.append({"id": name, "type": "defaultNode", "position": {"x": 0, "y": 0}, "data": {
        "id": "module", "name": name, "type": "defaultNode", "description": "", "icon": "", "params": [],
        "inputPorts": inputs, "outputPorts": outputs, "graph": {"nodes": graph.nodes, "edges": graph.edges}}})
    for port in inputs:
        outer.node(port["id"], "inPort", [], {key: port[key] for key in fmt(8)})
        outer.edges.append({"id": "i" + port["id"], "source": port["id"], "sourceHandle": "dout_0",
                            "target": name, "targetHandle": port["id"]})
    for port in outputs:
        outer.output((name, port["id"], {key: port[key] for key in fmt(8)}), port["id"])
    return outer


class MeasuredArrivals(unittest.TestCase):
    """Sums of positive terms cannot cancel, so the first nonzero sample of an impulse response is the arrival."""

    def random_design(self, rng):
        graph, signals = builder("a", "b", a=fmt(8, signed=False), b=fmt(8, signed=False))
        joins = {}
        for index in range(rng.randint(3, 12)):
            left, right = rng.choice(signals), rng.choice(signals)
            width = max(left[2]["widthValue"], right[2]["widthValue"]) + 1
            if rng.random() < 0.55:
                signals.append(graph.delay(f"n{index}", left, rng.randint(1, 4)))
            else:
                signals.append(graph.node(f"n{index}", "adder", [left, right], fmt(width, signed=False)))
                joins[f"n{index}"] = left[0], right[0]
        for signal in signals:
            graph.output(signal, "y_" + signal[0])
        return graph, joins

    def test_random_designs(self):
        rng = random.Random(72)
        seen = set()
        for number in range(60):
            graph, joins = self.random_design(rng)
            design = wrap(graph, "core") if number % 2 else graph
            prefix = "core/" if number % 2 else ""
            blocks, paths = analyze(design)
            measured = {}
            for origin in "ab":
                samples = simulate_batch({"module": design.module(), "samplePhase": "pre_edge", "clocks": 60, "inputs": {
                    name: [int(name == origin)] + [0] * 59 for name in "ab"}})["signals"]
                for name, row in samples.items():
                    if name.startswith("y_") and any(row):
                        measured[name, origin] = next(clock for clock, value in enumerate(row) if value)
            found = {(path["output"], path["input"]): sum(part["count"] for part in path["latency"][0]) for path in paths}
            self.assertEqual(found, measured)
            for node, (left, right) in joins.items():
                differences = {measured[f"y_{right}", o] - measured[f"y_{left}", o] for o in "ab"
                               if (f"y_{left}", o) in measured and (f"y_{right}", o) in measured}
                shared = bool(differences)
                if not shared:
                    first, second = (min(measured[f"y_{side}", o] for o in "ab" if (f"y_{side}", o) in measured)
                                     for side in (left, right))
                    differences = {second - first}
                item = blocks[prefix + node]
                seen.add((item["state"], shared))
                self.assertEqual(item["state"], "offset" if differences != {0} else "aligned")
                if item["state"] == "offset":
                    found = {offset["amount"] * (1 if offset["port_id"] == "din_1" else -1): offset for offset in item["offsets"]}
                    self.assertEqual(set(found), differences - {0})
                    offset = item["offsets"][0]
                    self.assertEqual(bool(offset["origins"]), shared)
        self.assertEqual(seen, {(state, shared) for state in ("aligned", "offset") for shared in (True, False)})


class Judgement(unittest.TestCase):
    def test_each_path_through_an_oscillator_has_its_own_latency(self):
        blocks, paths = analyze(shipped("frequency_translator"))
        latency = {path["input"]: (path["latency"][0][0]["count"], path["through_state"])
                   for path in paths if path["output"] == "y"}
        self.assertEqual(latency, {"x": (3, False), "phase_offset": (3, False), "tuning": (4, True)})
        self.assertEqual({item["state"] for item in blocks.values()}, {"aligned", "unknown"})
        design = shipped("frequency_translator")
        delay = next(node for node in design["graph"]["nodes"] if node["data"]["id"] == "delay")
        next(param for param in delay["data"]["params"] if param["id"] == "delay")["value"] = 2
        self.assertIn("offset", {item["state"] for item in analyze(design)[0].values()})

    def test_declared_latency_of_generated_modules(self):
        for name in ("channel_fir30", "cordic_rotator", "da_fir", "fir_filter", "halfband_filter", "nco_address",
                     "phase_to_complex", "reciprocal_newton", "complex_pipeline"):
            design = shipped(name)
            latencies = {part["count"] for path in analyze(design)[1] for arrival in path["latency"] for part in arrival}
            self.assertEqual(latencies, {design["graph"]["dataLatency"]}, name)

    def test_an_accepted_offset_is_intentional_until_it_changes(self):
        design = shipped("boxcar_moving_sum")
        (name, item), = analyze(design)[0].items()
        self.assertEqual((item["state"], late(item)), ("offset", {"din_1": 8}))
        node = next(node for node in design["graph"]["nodes"] if node["id"] == name)
        node["data"][INTENT_KEY] = item["signature"]
        accepted = accepted_offsets(design["graph"])
        self.assertEqual(accepted, {(name,): item["signature"]})
        self.assertEqual(analyze(design, accepted)[0][name]["state"], "intentional")
        delay = next(node for node in design["graph"]["nodes"] if node["data"]["id"] == "delay"
                     and any(p["id"] == "delay" and p["value"] > 1 for p in node["data"]["params"]))
        next(param for param in delay["data"]["params"] if param["id"] == "delay")["value"] = 7
        self.assertEqual(analyze(design, accepted)[0][name]["state"], "offset")

    def enabled(self, first, second, *, same=True, enable="inPort"):
        """Two branches of x. Each is a list of delays, True for one that the enable gates."""
        graph, (x,) = builder("x")
        bit = fmt(1, signed=False)
        params = {"value": 1} if enable == "constant" else None
        enables = [graph.node(name, enable, [], bit, params=params) for name in ("en0", "en1")]
        ends = []
        for branch, gates in enumerate((first, second)):
            signal = x
            for index, gated in enumerate(gates):
                name = f"d{branch}_{index}"
                signal = graph.node(name, "delay", [signal, enables[0 if same else branch]] if gated else [signal], x[2],
                    params={"delay": 1, "useClockEnable": gated}, input_names=["din_0", "enable"][:1 + gated])
            ends.append(signal)
        graph.output(graph.node("add", "adder", ends, fmt(9)), "y")
        for index, signal in enumerate(enables):
            graph.output(signal, f"e{index}")
        return analyze(graph)[0]["add"]

    def test_a_gated_delay_counts_samples(self):
        self.assertEqual(self.enabled([True], [True])["state"], "aligned")
        item = self.enabled([True, True, False], [True, False])
        self.assertEqual((item["state"], item["offsets"][0]["amount"], item["offsets"][0]["unit"],
                          item["offsets"][0]["enable"]), ("offset", 1, "samples", "en0"))
        self.assertEqual(self.enabled([True], [False])["state"], "unknown", "one sample is not one clock")
        self.assertEqual(self.enabled([True], [True], same=False)["state"], "unknown")
        item = self.enabled([True, True], [False], enable="constant")
        self.assertEqual((item["state"], item["offsets"][0]["unit"]), ("offset", "clocks"))

    def test_feedback_has_no_age_but_can_be_an_origin(self):
        graph, (x,) = builder("x")
        total = fmt(12)
        graph.node("add", "adder", [x, ("z", "dout_0", total)], fmt(13))
        graph.node("q", "quantize", [("add", "dout_0", fmt(13))], None,
                   outputs=[("dout_0", total), ("overflow", fmt(1, signed=False))])
        z = graph.delay("z", ("q", "dout_0", total), 1)
        held = graph.delay("held", z, 2)
        graph.output(graph.node("same_state", "subtractor", [z, held], fmt(13)), "y0")
        graph.output(graph.node("against_input", "subtractor", [z, x], fmt(13)), "y1")
        blocks, paths = analyze(graph)
        self.assertEqual({name: item["state"] for name, item in blocks.items()},
                         {"add": "unknown", "same_state": "offset", "against_input": "unknown"})
        self.assertIn("comes back", blocks["add"]["message"])
        self.assertEqual(late(blocks["same_state"]), {"din_1": 2})
        self.assertEqual({path["through_state"] for path in paths if path["output"] == "y0"}, {True})

    def test_constants_are_never_late(self):
        graph, (x,) = builder("x")
        c = graph.node("c", "constant", [], fmt(8), params={"value": 3})
        graph.output(graph.node("add", "adder", [graph.delay("z", x, 2), c], fmt(9)), "y")
        self.assertEqual(analyze(graph)[0], {})

    def test_a_memory_joins_write_data_and_address_but_not_the_read_address(self):
        address, bit, word = fmt(2, signed=False), fmt(1, signed=False), fmt(8)
        graph, (wa, d, ra, we) = builder("wa", "d", "ra", "we", wa=address, d=word, ra=address, we=bit)
        ram = graph.node("ram", "simpleDualRAM", [wa, graph.delay("late", d, 1), graph.delay("read", ra, 5), we], word,
                         input_names=["din_0", "din_1", "din_2", "we"], params={"depth": 4, "words": "0,0,0,0", "mode": "read_first"})
        rom = graph.node("rom", "rom", [ra], word, params={"words": "1,2,3,4"})
        graph.output(graph.node("both", "adder", [ram, rom], fmt(9)), "y")
        blocks, _ = analyze(graph)
        self.assertEqual(late(blocks["ram"]), {"din_1": 1})
        self.assertEqual(late(blocks["both"]), {"din_0": 5})

    def test_branches_are_aligned_exactly_when_they_are_equal(self):
        rng = random.Random(3)
        samples = {"x": [rng.randint(-100, 100) for _ in range(200)],
                   **{f"e{i}": [rng.randint(0, 1) for _ in range(200)] for i in (0, 1)}}
        verdicts = set()
        for _ in range(60):
            graph, (x, *enables) = builder("x", "e0", "e1", e0=fmt(1, signed=False), e1=fmt(1, signed=False))
            ends = []
            for branch in range(2):
                signal = x
                for index in range(rng.randint(1, 3)):
                    gate = rng.choice([None, None, *enables])
                    signal = graph.node(f"d{branch}_{index}", "delay", [signal, gate] if gate else [signal], x[2],
                                        params={"delay": rng.randint(1, 2), "useClockEnable": bool(gate)},
                                        input_names=["din_0", "enable"][:1 + bool(gate)])
                ends.append(signal)
                graph.output(signal, f"y{branch}")
            graph.output(graph.node("join", "subtractor", ends, fmt(9)), "y")
            state = analyze(graph)[0]["join"]["state"]
            result = simulate_batch({"module": graph.module(), "inputs": samples})["signals"]
            verdicts.add(state)
            self.assertEqual(state == "aligned", result["y0"] == result["y1"], json.dumps(graph.module()["graph"]["edges"]))
        self.assertEqual(verdicts, {"aligned", "offset", "unknown"})

    def test_names_and_ids_do_not_change_a_verdict(self):
        def rename(graph, names):
            for node in graph["nodes"]:
                names.setdefault(node["id"], f"n{hash_order(node['id'])}")
            for node in graph["nodes"]:
                node["id"] = names[node["id"]]
                node["data"].pop("name", None) if node["data"]["id"] not in ("inPort", "outPort", "module") else None
            for edge in graph["edges"]:
                edge["source"], edge["target"] = names[edge["source"]], names[edge["target"]]

        for name in ("serial_fir", "lms_filter", "fft_64", "frequency_translator", "boxcar_moving_sum"):
            before = [(item["state"], item["message"].count("arrives")) for item in analyze(shipped(name))[0].values()]
            for salt in (1, 2, 3):
                design = shipped(name)
                rng = random.Random(salt)

                def hash_order(_):
                    return rng.getrandbits(60)
                rename(design["graph"], {})
                after = [(item["state"], item["message"].count("arrives")) for item in analyze(design)[0].values()]
                self.assertEqual(sorted(after), sorted(before), name)

    def test_two_signals_of_one_loop_are_not_comparable(self):
        for first, second in (("a", "z"), ("z", "a")):
            graph, (x,) = builder("x")
            word = fmt(12)
            graph.node("add", "adder", [x, (second, "dout_0", word)], fmt(13))
            quantized = graph.node(first, "quantize", [("add", "dout_0", fmt(13))], None,
                                   outputs=[("dout_0", word), ("overflow", fmt(1, signed=False))])
            held = graph.delay(second, (quantized[0], "dout_0", word), 1)
            graph.output(graph.node("join", "subtractor", [(first, "dout_0", word), held], fmt(13)), "y")
            self.assertEqual(analyze(graph)[0]["join"]["state"], "unknown")

    def test_every_origin_of_an_offset_is_reported_and_accepted_together(self):
        def design(delay):
            graph, (x, y) = builder("x", "y")
            early = graph.node("early", "adder", [x, y], fmt(9))
            old = graph.node("old", "adder", [graph.delay("zx", x, 1), graph.delay("zy", y, delay)], fmt(9))
            graph.output(graph.node("join", "subtractor", [early, old], fmt(10)), "y0")
            return graph
        item = analyze(design(3))[0]["join"]
        self.assertEqual([(offset["origins"], offset["amount"]) for offset in item["offsets"]], [(["x"], 1), (["y"], 3)])
        self.assertIn("3 clocks after din_0, measured from y", item["message"])
        accepted = {("join",): item["signature"]}
        self.assertEqual(analyze(design(3), accepted)[0]["join"]["state"], "intentional")
        self.assertEqual(analyze(design(7), accepted)[0]["join"]["state"], "offset")

    def test_write_to_read_latency_of_each_memory_mode(self):
        address, bit, word = fmt(2, signed=False), fmt(1, signed=False), fmt(8)
        kinds = {"ram": (["a", "d", "w"], ["mode"]), "simpleDualRAM": (["a", "d", "b", "w"], ["mode"]),
                 "dualRAM": (["a", "d", "b", "w"], ["mode", "writerMode"]),
                 "trueDualRAM": (["a", "d", "b", "e", "w", "v"], ["modeA", "modeB"])}
        for kind, (inputs, modes) in kinds.items():
            for mode in ("read_first", "write_first", "no_change"):
                shapes = {"a": address, "b": address, "w": bit, "v": bit, "d": word, "e": word}
                graph, signals = builder(*inputs, **{name: shapes[name] for name in inputs})
                enables = {"trueDualRAM": ["we_a", "we_b"]}.get(kind, ["we"])
                names = [f"din_{i}" for i in range(len(inputs) - len(enables))] + enables
                outputs = [(f"dout_{i}", word) for i in range(len(modes))] + [("dout_2", bit)] * (kind == "trueDualRAM")
                other = "write_first" if mode == "read_first" else "read_first"
                graph.node("mem", kind, signals, None, input_names=names, outputs=outputs,
                           params={"depth": 4, "words": "0,0,0,0", **dict(zip(modes, (mode, other)))})
                for index, (handle, shape) in enumerate(outputs):
                    graph.output(("mem", handle, shape), f"y{index}")
                samples = {name: [0] * 8 for name in inputs}
                samples["d"][2], samples["w"][2] = 5, 1
                result = simulate_batch({"module": graph.module(), "inputs": samples, "samplePhase": "pre_edge"})["signals"]
                found = {path["output"]: path["latency"] for path in analyze(graph)[1] if path["input"] == "d"}
                for index in range(len(modes)):
                    clocks = next(i for i, value in enumerate(result[f"y{index}"]) if value) - 2
                    self.assertEqual(found[f"y{index}"][0][0]["count"], clocks, (kind, mode, index))

    def test_a_black_box_is_an_origin_and_does_not_judge_its_inputs(self):
        for names in (["enable"], ["reset"], ["din_0", "other"]):
            graph, (x,) = builder("x")
            inputs = [x, graph.delay("z", x, 3)][:len(names)]
            box = graph.node("box", "blackbox", inputs, fmt(8), input_names=names,
                             params={"module_name": "ip", "hdl_language": "verilog", "hdl_content": ""})
            graph.output(graph.node("mixed", "adder", [x, box], fmt(9)), "y0")
            graph.output(graph.node("own", "adder", [box, graph.delay("late", box, 2)], fmt(9)), "y1")
            blocks, _ = analyze(graph)
            self.assertEqual((blocks["mixed"]["state"], late(blocks["own"])), ("unknown", {"din_1": 2}), names)
            self.assertEqual("box" in blocks and blocks["box"]["state"], "unknown" if len(names) > 1 else False)

    def test_an_enable_that_is_never_on(self):
        self.assertEqual(self.enabled([True], [False], enable="ground")["state"], "unknown")

    def test_the_enable_of_an_assertion_belongs_to_its_data(self):
        for delay, state in ((0, "aligned"), (2, "offset")):
            graph, (x,) = builder("x", x=fmt(1, signed=False))
            graph.node("check", "assertion", [graph.delay("d", x, 2), graph.delay("e", x, 2 + delay)], None,
                       input_names=["din_0", "enable"], params={"useClockEnable": True})
            self.assertEqual(analyze(graph)[0].get("check", {"state": "aligned"})["state"], state)


class Interfaces(unittest.TestCase):
    def test_route(self):
        client, design = internal_client(), shipped("boxcar_moving_sum")
        answer = client.post("/api/alignment/", json={"module": design})
        item, = answer.json["blocks"]
        self.assertEqual((answer.status_code, item["state"]), (200, "offset"))
        accepted = [{"node_path": item["node_path"], "signature": item["signature"]}]
        self.assertEqual(client.post("/api/alignment/", json={"module": design, "accepted": accepted})
                         .json["blocks"][0]["state"], "intentional")
        for body, status in (({}, 400), ({"module": design, "accepted": [{}]}, 400), ({"module": {}}, 422)):
            self.assertEqual(client.post("/api/alignment/", json=body).status_code, status)

    def test_every_shipped_design_can_be_analyzed(self):
        for path in [*SHIPPED.glob("*.json"), *SHIPPED.parent.glob("ip/*.json")]:
            with self.subTest(path.stem):
                analyze(json.loads(path.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()

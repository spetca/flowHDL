"""Compare every primitive with an independent numerical reference, in simulation and in exported Verilog."""

from decimal import Decimal
import json
from pathlib import Path
from random import Random
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
RTL = "--rtl" in sys.argv
if RTL:
    sys.argv.remove("--rtl")
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from app import internal_client
from app.services.cosim import cosimulate
from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.experiments import describe_channels
from flow_compiler.ir_schema import normalize_and_validate_ir
from reference_models import REFERENCES, limits, wrap

CLOCKS = 48
WIDTHS = [1, 2, 3, 5, 8, 16, 17, 31, 32, 33, 64, 65, 100]
CATALOG = json.loads((ROOT / "schemas/block-contracts.v1.json").read_text(encoding="utf-8"))["blocks"]
SCALAR = {"rom", "nco"}
NO_LANES = SCALAR | {"ram", "simpleDualRAM", "dualRAM", "trueDualRAM", "fir"}
# These build many wires per unit, so fewer units give the same variety in reasonable time.
UNITS = {"lanePack": 15, "laneUnpack": 15, "muxN": 20, "multiportSwitch": 20, "bitConcat": 16, "abs": 15, "quantize": 64, "fir": 80, "multiplier": 60}
REAL_ONLY = SCALAR | {"compare", "bitConcat", "bitSlice", "bitRotate", "logicalAnd", "logicalOr", "logicalXor",
                      "logicalNot", "ground"}


def shape(width, signed=True, fraction=0, complex=False, lanes=1):
    return {"width": width, "signed": signed, "fraction": fraction, "complex": complex, "lanes": lanes}


BIT = shape(1, False)


def port_fields(fmt):
    """Editor port fields. Real fixed-point formats must say so."""
    return {"widthValue": fmt["width"], "signed": fmt["signed"], "fractionBits": fmt["fraction"],
            "parallelization": fmt["lanes"], "dataType": "complex" if fmt["complex"] else "fixed" if fmt["fraction"] else "int"}


class Cases:
    """Random legal parameters and formats. ``make(kind)`` returns (parameters, input formats, output formats)."""

    def __init__(self, seed):
        self.rng, self.count = Random(seed), 0

    def fmt(self, kind, widths=WIDTHS, like=None):
        rng, width = self.rng, self.rng.choice(widths)
        return {**shape(width, rng.random() < .6, rng.randint(0, width + 3) if rng.random() < .5 else 0,
                        kind not in REAL_ONLY and rng.random() < .3,
                        1 if kind in NO_LANES else rng.choice([1, 1, 1, 2, 3])),
                **({"complex": like["complex"], "lanes": like["lanes"]} if like else {})}

    def grow(self, fmt):
        """A format that holds every value of ``fmt``: the same one, or a wider one."""
        return {**fmt, "width": fmt["width"] + self.rng.choice([0, 0, 1, 7])}

    def value(self, fmt):
        low, high = limits(fmt)
        return self.rng.choice([low, high, 0, max(low, -1), self.rng.randint(low, high)])

    def part_of(self, fmt):
        """A format whose every value also fits in ``fmt``."""
        width = self.rng.randint(max(1, fmt["width"] - 4), fmt["width"])
        if fmt["signed"] and fmt["width"] > 1 and self.rng.random() < .4:
            return {**fmt, "signed": False, "width": min(width, fmt["width"] - 1)}
        return {**fmt, "width": width}

    def sample(self, kind, port, inputs, outputs):
        rng, fmt = self.rng, inputs[port]
        if port in ("reset", "enable"):
            return int(rng.random() < (.15 if port == "reset" else .7))
        low, high = limits(fmt)
        if port == "amount":
            width = inputs["din_0"]["width"]
            return min(high, rng.choice([0, 1, width - 1, width, width + 1, rng.randint(low, high)]))
        if kind == "quantize" and (drop := fmt["fraction"] - outputs["dout_0"]["fraction"]) > 0 and rng.random() < .7:
            # Rounding differs only at and next to the exact half step.
            step, half = 1 << drop, 1 << drop - 1
            value = rng.randint(low // step, high // step) * step + rng.choice([0, 1, half - 1, half, half + 1])
            return min(high, max(low, value))
        return self.value(fmt)

    def make(self, kind):
        """Leave out about half of the parameters that equal their documented default."""
        params, inputs, outputs = self.explicit(kind)
        self.count += 1
        defaults = {name: spec.get("default") for name, spec in CATALOG[kind]["parameters"].items()}
        if kind == "fir":  # Without a fraction width, the coefficients are integers and need a tap count.
            del defaults["coefficientFractionBits"]
        return ({name: value for name, value in params.items() if value != defaults.get(name) or type(value) is not
                 type(defaults[name]) or self.rng.random() < .5}, inputs, outputs)

    def controls(self):
        params = {name: self.rng.random() < .5 for name in ("useClockEnable", "useLocalReset")}
        return params, {port: BIT for name, port in (("useClockEnable", "enable"), ("useLocalReset", "reset"))
                        if params[name]}

    def explicit(self, kind):
        rng, a = self.rng, self.fmt(kind)
        one = lambda params, source, target: (params, {"din_0": source}, {"dout_0": target})
        if kind in {"adder", "subtractor", "multiplier"}:
            b = {**self.fmt(kind), "lanes": a["lanes"]}
            if kind == "multiplier" and rng.random() < .5:
                b.update(complex=a["complex"], signed=a["signed"])
            signed, product = a["signed"] or b["signed"], kind == "multiplier"
            paired = a["complex"] or b["complex"]
            if product:
                fraction, width = a["fraction"] + b["fraction"], a["width"] + b["width"]
                if a["complex"] and b["complex"]:
                    signed, width = True, width + (1 if signed else 2)
            else:
                fraction = max(a["fraction"], b["fraction"])
                whole = [f["width"] - f["fraction"] + (signed and not f["signed"]) for f in (a, b)]
                width = max(whole) + fraction + 1
            return {}, {"din_0": a, "din_1": b}, {"dout_0": shape(width, signed, fraction, paired, a["lanes"])}
        if kind == "gain":
            gain = rng.choice([0, 1, -1, 3, -7, 1000000, -1000000])
            return one({"gain": gain}, a, {**a, "signed": a["signed"] or gain < 0, "width": rng.choice(WIDTHS)
                                           if a["fraction"] == 0 else a["width"] + rng.choice([0, 3, 20])})
        if kind == "negate":
            return one({}, a, self.grow({**a, "signed": True, "width": a["width"] + 1}))
        if kind == "abs":
            if a["complex"]:  # The square root of a wide word is slow to simulate.
                a["width"], a["fraction"] = min(a["width"], 20), min(a["fraction"], 20)
            return one({}, a, {**a, "signed": False, "complex": False,
                               "width": a["width"] + (a["complex"] and not a["signed"])})
        if kind == "quantize":
            target = self.fmt(kind, like=a)
            if self.count % 4:  # Most units drop fraction bits. The rest keep or add some.
                a["fraction"] = max(a["fraction"], rng.randint(1, 20))
                target["fraction"] = a["fraction"] - rng.randint(1, a["fraction"])
            return ({"rounding": ["floor", "toward_zero", "half_up", "nearest_even"][self.count // 8 % 4],
                     "overflow": ["wrap", "saturate"][self.count % 2]}, {"din_0": a},
                    {"dout_0": target, "overflow": {**BIT, "lanes": a["lanes"]}})
        if kind == "compare":
            return ({"operation": rng.choice(["eq", "ne", "lt", "le", "gt", "ge"])},
                    {"din_0": a, "din_1": self.fmt(kind, like=a)}, {"dout_0": {**BIT, "lanes": a["lanes"]}})
        if kind in {"bitShiftLeft", "bitShiftRight"}:
            params = {"arithmetic": rng.random() < .5} if kind == "bitShiftRight" else {}
            if rng.random() < .5 and not a["complex"] and a["lanes"] == 1:
                return params, {"din_0": a, "amount": shape(rng.choice([1, 3, 7, 16]), False)}, {"dout_0": a}
            return one({**params, "amount": rng.choice([0, 1, a["width"] - 1, a["width"], 511])}, a, a)
        if kind == "bitRotate":
            return one({"amount": rng.randint(0, 63), "direction": rng.choice(["left", "right"])}, a, a)
        if kind == "bitConcat":
            count = rng.randint(2, 16)
            parts = [self.fmt(kind, like=a) for _ in range(count)]
            width = sum(part["width"] for part in parts)
            return ({"numInputs": count}, {f"din_{i}": part for i, part in enumerate(parts)},
                    {"dout_0": self.grow(shape(width, rng.random() < .5, 0, False, a["lanes"]))})
        if kind == "bitSlice":
            low = rng.randrange(a["width"])
            high = rng.randrange(low, a["width"])
            return one({"hi": high, "lo": low}, a, self.grow(shape(high - low + 1, False, 0, False, a["lanes"])))
        if kind in {"logicalAnd", "logicalOr", "logicalXor"}:
            b = self.fmt(kind, like=a)
            width = max(a["width"], b["width"])
            return {}, {"din_0": a, "din_1": b}, {"dout_0": self.grow(shape(width, rng.random() < .5, 0, False, a["lanes"]))}
        if kind == "logicalNot":
            return one({}, a, self.grow({**a, "signed": rng.random() < .5}))
        if kind in {"constant", "ground"}:
            return ({"value": self.value(a)} if kind == "constant" else {}), {}, {"dout_0": a}
        if kind == "terminate":
            return {}, {"din_0": a}, {}
        if kind == "assertion":
            params, controls = self.controls()
            del params["useLocalReset"]
            controls.pop("reset", None)
            return params, {"din_0": {**a, "complex": False}, **controls}, {}
        if kind in {"mux2", "muxN", "multiportSwitch"}:
            count = 2 if kind == "mux2" else rng.choice([2, 3, 4, 4, 5, 8, 9, 15, 16])
            select = BIT if kind == "mux2" else shape((count - 1).bit_length() + rng.randint(0, 1), False)
            return ({} if kind == "mux2" else {"numInputs": count},
                    {"sel": select, **{f"din_{i}": self.part_of(a) for i in range(count)}}, {"dout_0": self.grow(a)})
        if kind == "demux2":
            return {}, {"sel": BIT, "din_0": a}, {"dout_0": self.grow(a), "dout_1": self.grow(a)}
        if kind == "realImagToComplex":
            a["complex"] = False
            return {}, {"din_0": a, "din_1": a}, {"dout_0": {**a, "complex": True}}
        if kind == "complexToRealImag":
            real = {**a, "complex": False}
            return {}, {"din_0": {**a, "complex": True}}, {"dout_0": real, "dout_1": real}
        if kind in {"lanePack", "laneUnpack"}:
            count = rng.randint(2, 5)
            if kind == "laneUnpack":
                return ({"count": count}, {"din_0": {**a, "lanes": a["lanes"] * count}},
                        {f"dout_{i}": a for i in range(count)})
            parts = {f"din_{i}": {**a, "lanes": rng.randint(1, 3)} for i in range(count)}
            return {"count": count}, parts, {"dout_0": {**a, "lanes": sum(part["lanes"] for part in parts.values())}}
        if kind in {"delay", "accumulator", "fir"}:
            params, controls = self.controls()
            target = a
            if kind == "delay":
                params.update(delay=rng.choice([0, 1, 2, 5]), initialValue=self.value(a))
            elif kind == "accumulator":
                target = {**a, "width": max(a["fraction"], 1) + rng.choice([0, 1, 8, 40])}
                params["initialValue"] = self.value(target)
            else:
                target = {**a, "signed": True, "width": max(1, a["width"] + rng.choice([-3, 0, 4, 30]))}
                small = {**a, "width": min(a["width"], 12)}
                params["initialValue"] = self.value(small)
                count = rng.randint(2, 7)
                if rng.random() < .5:
                    taps = [rng.randint(-99, 99) for _ in range(count)]
                    params.update(tapCount=count, coefficients=",".join(map(str, taps)))
                else:
                    fraction = rng.choice([0, 5, 16])
                    # Odd multiples of half a step are exact ties.
                    taps = [Decimal(rng.randint(-(2 << fraction), (2 << fraction) - 1) * 2 + 1) / (2 << fraction)
                            if rng.random() < .5 else Decimal(rng.randint(-19000, 19000)) / 10000 for _ in range(count)]
                    if rng.random() < .6:
                        taps += taps[::-1][rng.randint(0, 1):]
                    params.update(coefficients=",".join(f"{tap:f}" for tap in taps), coefficientWidth=18,
                                  coefficientFractionBits=fraction)
            return params, {"din_0": a, **controls}, {"dout_0": target}
        if kind == "nco":
            width, table, output = rng.choice([(32, 10, 16), (64, 11, 32), (8, 4, 4), (rng.randint(12, 64), rng.randint(4, 12),
                                                                                      rng.randint(4, 32))])
            params = {"accum_width": width, "lut_size": table, "output_width": output,
                      "phase_trunc": rng.randint(0, min(32, width - table)) if rng.random() < .3 else 0}
            return (params, {"phase_inc": shape(rng.choice([4, width]), False)},
                    {"sin": shape(output), "cos": shape(output)})
        # Memories
        if rng.random() < .1:
            a["width"] = 256  # Two components fill the widest memory word.
        depth = rng.randint(1, 9)
        address = shape(max(1, (depth - 1).bit_length()), False)
        stored = shape(a["width"] * 2, False) if a["complex"] else a
        params = {"words": ",".join(str(self.value(stored)) for _ in range(depth if kind == "rom" else rng.randint(1, depth)))}
        mode = lambda: rng.choice(["read_first", "write_first", "no_change"])
        if kind == "rom":
            controls = {"enable": BIT} if rng.random() < .5 else {}
            return {**params, "useClockEnable": bool(controls)}, {"din_0": address, **controls}, {"dout_0": a}
        params["depth"] = 0 if params["words"].count(",") == depth - 1 else depth  # 0 takes the depth from the words.
        if kind == "ram":
            return {**params, "mode": mode()}, {"din_0": address, "din_1": a, "we": BIT}, {"dout_0": a}
        if kind == "trueDualRAM":
            return ({**params, "modeA": mode(), "modeB": mode()},
                    {"din_0": address, "din_1": a, "din_2": address, "din_3": a, "we_a": BIT, "we_b": BIT},
                    {"dout_0": a, "dout_1": a, "dout_2": BIT})
        inputs = {"din_0": address, "din_1": a, "din_2": address, "we": BIT}
        if kind == "simpleDualRAM":
            return {**params, "mode": mode()}, inputs, {"dout_0": a}
        if kind == "dualRAM":
            return {**params, "mode": mode(), "writerMode": mode()}, inputs, {"dout_0": a, "dout_1": a}
        raise KeyError(f"No reference cases for block kind {kind!r}")


def pins(name, fmt):
    """Physical signal name of each lane and component."""
    parts = ["_re", "_im"] if fmt["complex"] else [""]
    lanes = [f"_{lane}" for lane in range(fmt["lanes"])] if fmt["lanes"] > 1 else [""]
    return [[name + part + lane for part in parts] for lane in lanes]


class References(unittest.TestCase):
    maxDiff = 2000

    def test_every_primitive_has_a_reference(self):
        kinds = {kind for kind, contract in CATALOG.items() if contract["status"] in ("implemented", "verified")}
        self.assertEqual(set(REFERENCES), kinds)

    def build(self, kind, count, seed):
        """Put many random units side by side in one design, each with its own inputs."""
        cases, g = Cases(seed), GraphBuilder(f"reference_{kind}", "", "")
        stimulus, expected = {}, {}
        resets = [cases.rng.random() < .08 for _ in range(CLOCKS)]
        for number in range(count):
            params, inputs, outputs = cases.make(kind)
            samples, sources = {}, []
            for port, fmt in inputs.items():
                name = f"x{number}_{port}"
                sources.append(g.node(name, "inPort", [], port_fields(fmt)))
                samples[port] = [[tuple(cases.sample(kind, port, inputs, outputs) for _ in lane) for lane in pins(name, fmt)]
                                 for _ in range(CLOCKS)]
                if port == "we_b":  # The simulator stops at a forbidden double write. test_forbidden_write covers it.
                    depth = params.get("depth", 0) or params["words"].count(",") + 1
                    for clock, value in enumerate(samples[port]):
                        if samples["din_0"][clock] == samples["din_2"][clock] and samples["din_0"][clock][0][0] < depth:
                            value[0] = (0,)
                if kind == "assertion" and port == "din_0":  # It must hold here. test_assertions.py covers failures.
                    samples[port] = [[(value or (-1 if fmt["signed"] else 1),) for value, in clock] for clock in samples[port]]
                for lane, names in enumerate(pins(name, fmt)):
                    for part, pin in enumerate(names):
                        stimulus[pin] = [clock[lane][part] for clock in samples[port]]
            node = g.node(f"u{number}", kind, sources, None, params=params, input_names=list(inputs),
                          outputs=[(port, port_fields(fmt)) for port, fmt in outputs.items()])
            step = REFERENCES[kind](params, inputs, outputs)
            results = [step({port: values[clock] for port, values in samples.items()}, resets[clock])
                       for clock in range(CLOCKS)]
            for port, fmt in outputs.items():
                name = f"y{number}_{port}"
                g.output((node[0], port, port_fields(fmt)), name)
                for lane, names in enumerate(pins(name, fmt)):
                    for part, pin in enumerate(names):
                        expected[pin] = [clock[port][lane][part] for clock in results], (params, inputs, outputs)
        if not expected:  # A sink has no result, so check that its input still reaches the rest of the design.
            for number, source in enumerate([n for n in g.nodes if n["data"]["id"] == "inPort"]):
                fmt = source["data"]["outputPorts"][0]
                g.output((source["id"], "dout_0", {k: v for k, v in fmt.items() if k not in ("id", "name")}), f"y{number}")
                for pin in [pin for pin in stimulus if pin.startswith(source["id"])]:
                    expected[f"y{number}" + pin[len(source["id"]):]] = stimulus[pin], "terminate"
        return g.module(), stimulus, resets, expected

    def check(self, backend, actual, expected):
        for pin, (samples, case) in expected.items():
            if actual[pin] != samples:
                clock = next(i for i, pair in enumerate(zip(actual[pin], samples)) if pair[0] != pair[1])
                self.fail(f"{backend} {pin} at clock {clock}: {actual[pin][clock]}, expected {samples[clock]}; {case}")

    def compare(self, kind):
        module, stimulus, resets, expected = self.build(kind, UNITS.get(kind, 40), f"{kind} 0.6.2")
        response = internal_client().post("/api/simulate/batch", json={
            "module": module, "inputs": stimulus, "clocks": CLOCKS, "samplePhase": "post_edge",
            "controls": {"reset": resets}})
        self.assertEqual(response.status_code, 200, str(response.json)[:2000])
        actual = {pin: list(map(int, response.json["signals"][pin])) for pin in expected}
        self.check("Amaranth", actual, expected)
        if RTL:
            module, _ = normalize_and_validate_ir(module)
            ports = [p for p in describe_channels(module) if p["role"] != "internal"]
            with tempfile.TemporaryDirectory() as work:
                actual = cosimulate(module, stimulus, ports, resets, Path(work), "icarus", temporary=True)
            self.check("Icarus", actual, expected)


    def test_forbidden_write(self):
        address, data = shape(2, False), shape(8)
        g = GraphBuilder("forbidden_write", "", "")
        ports = {"din_0": address, "din_1": data, "din_2": address, "din_3": data, "we_a": BIT, "we_b": BIT}
        sources = [g.node(port, "inPort", [], port_fields(fmt)) for port, fmt in ports.items()]
        outputs = [("dout_0", data), ("dout_1", data), ("dout_2", BIT)]
        g.node("ram", "trueDualRAM", sources, None, params={"words": "1,2,3,4"}, input_names=list(ports),
               outputs=[(port, port_fields(fmt)) for port, fmt in outputs])
        for port, fmt in outputs:
            g.output(("ram", port, port_fields(fmt)), port)
        inputs = {"din_0": [1, 1, 1], "din_1": [7, 7, 7], "din_2": [0, 1, 1], "din_3": [9, 9, 9],
                  "we_a": [0, 1, 0], "we_b": [0, 1, 0]}
        response = internal_client().post("/api/simulate/batch", json={"module": g.module(), "inputs": inputs, "clocks": 3})
        self.assertEqual(response.status_code, 422)
        self.assertEqual([(d["code"], d["clock"]) for d in response.json["diagnostics"]], [("E_RAM_WRITE_COLLISION", 2)])
        step = REFERENCES["trueDualRAM"]({"words": "1,2,3,4"}, ports, dict(outputs))
        rows = [step({port: [(values[clock],)] for port, values in inputs.items()}, False) for clock in range(3)]
        expected = {port: [row[port][0][0] for row in rows] for port, _ in outputs}
        self.assertEqual(expected["dout_2"], [0, 1, 0])
        self.assertEqual(expected["dout_0"], [2, 2, 2])  # Neither write happened.
        if RTL:
            module, _ = normalize_and_validate_ir(g.module())
            ports = [p for p in describe_channels(module) if p["role"] != "internal"]
            with tempfile.TemporaryDirectory() as work:
                self.assertEqual(cosimulate(module, inputs, ports, [False] * 3, Path(work), "icarus", temporary=True), expected)


# One test per kind, so that a failure names the block and one block can run alone.
for _kind in REFERENCES:
    setattr(References, f"test_{_kind}", lambda self, kind=_kind: self.compare(kind))


if __name__ == "__main__":
    unittest.main()

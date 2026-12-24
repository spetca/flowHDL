"""Damage valid designs. Each result must be a clear rejection or a design that still exports, never a crash."""

import copy
import json
from pathlib import Path
from random import Random
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from app import internal_client
from reference_models import REFERENCES
from test_references import CATALOG, References

JUNK = [None, "", "abc", -1, 0, 1, 2, 1 << 70, 1.5, True, [], [1], {}, {"id": "x"}]
ROUNDS = 8
FIELDS = ["width", "fractionWidth", "signed", "samplesPerCycle", "kind", "complexity", "shape", "scalar", "type", "timing"]
HUGE = [1 << 13, (1 << 13) + 1, 1 << 20, -(1 << 20), 1 << 70, "x\0", "\ud800", "rst"]


def places(value, path=()):
    """Every key and index in a document."""
    items = value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ()
    for key, child in items:
        yield (*path, key)
        yield from places(child, (*path, key))


def damage(rng, module):
    module = copy.deepcopy(module)
    if rng.random() < .15:
        # The same change everywhere, so that both ends of each wire still agree.
        field, value = rng.choice(FIELDS), rng.choice(JUNK + HUGE)
        for path in [path for path in places(module) if path[-1] == field]:
            parent = module
            for key in path[:-1]:
                parent = parent[key]
            parent[field] = value
        return module, (field, value)
    path = rng.choice(list(places(module)))
    parent = module
    for key in path[:-1]:
        parent = parent[key]
    key, action = path[-1], rng.choice(["replace", "replace", "delete", "duplicate", "borrow"])
    if action == "delete":
        del parent[key]
    elif action == "duplicate" and isinstance(parent, list):
        parent.insert(key, copy.deepcopy(parent[key]))
    elif action == "borrow":
        other = module
        for step in rng.choice([p for p in places(module) if p[-1] == key]):
            other = other[step]
        parent[key] = copy.deepcopy(other)
    else:
        parent[key] = copy.deepcopy(rng.choice(JUNK + HUGE))
    return module, (action, path)


class Malformed(unittest.TestCase):
    def check(self, kind, nested):
        rng = Random(f"{kind} {nested}")
        module = References().build(kind, 1, f"malformed {kind}")[0]
        if nested:
            module = inside_subsystem(module)
        client = internal_client()
        self.assertEqual(client.post("/api/generate-hdl/", json={"module": module}).status_code, 200)
        for _ in range(ROUNDS):
            damaged, change = damage(rng, module)
            if rng.random() < .3:
                damaged, second = damage(rng, damaged)
                change = change, second
            with self.subTest(kind=kind, nested=nested, change=change):
                response = client.post("/api/validate/", json={"module": damaged})
                if response.status_code == 200 and response.json.get("success", True):
                    response = client.post("/api/generate-hdl/", json={"module": damaged})
                    self.assertEqual(response.status_code, 200, str(response.json)[:600])
                    response = client.post("/api/simulate/batch", json={"module": damaged, "inputs": {}, "clocks": 2})
                    if kind == "assertion" and response.status_code == 422:  # Its condition is false for zeros.
                        self.assertEqual({item["code"] for item in response.json["diagnostics"]}, {"E_ASSERTION"})
                        continue
                    self.assertEqual(response.status_code, 200, str(response.json)[:600])
                else:
                    self.assertIn(response.status_code, (200, 400, 422), str(response.json)[:600])
                    self.assertTrue(response.json.get("diagnostics") or response.json.get("error"), response.json)


class Limits(unittest.TestCase):
    def rejected(self, module, code):
        for route in ("validate/", "generate-hdl/", "simulate/batch"):
            response = internal_client().post(f"/api/{route}", json={"module": module, "inputs": {}, "clocks": 1})
            self.assertEqual(response.status_code, 422, (route, str(response.json)[:300]))
            self.assertIn(code, {item["code"] for item in response.json["diagnostics"]}, route)

    def design(self, kind="negate"):
        return References().build(kind, 1, f"limits {kind}")[0]

    def unit(self, module):
        return next(node for node in module["graph"]["nodes"] if node["id"] == "u0")["data"]

    def test_parameter_limits(self):
        for kind, contract in CATALOG.items():
            if kind not in REFERENCES:
                continue
            for name, spec in contract["parameters"].items():
                for bound, step in (("minimum", -1), ("maximum", 1)):
                    if bound not in spec:
                        continue
                    module = self.design(kind)
                    data = self.unit(module)
                    data["params"] = [p for p in data["params"] if p["id"] != name]
                    data["params"].append({"id": name, "name": name, "value": spec[bound] + step})
                    response = internal_client().post("/api/validate/", json={"module": module})
                    with self.subTest(kind=kind, name=name, bound=bound):
                        self.assertEqual(response.status_code, 422)
                        self.assertTrue(any(item["code"].startswith("E_BLOCK_PARAMETER") and name in item["message"]
                                            for item in response.json["diagnostics"]), response.json)

    def test_reserved_and_unwritable_names(self):
        for name, code in (("rst", "E_NODE_NAME_RESERVED"), ("clk", "E_NODE_NAME_RESERVED"),
                           ("ports", "E_NODE_NAME_RESERVED"), ("_sigs", "E_NODE_NAME_RESERVED"),
                           ("a\0", "E_NODE_NAME_INVALID"), ("\ud800", "E_NODE_NAME_INVALID")):
            for index in (0, -1):
                module = self.design()
                module["graph"]["nodes"][index]["data"]["name"] = name
                with self.subTest(name=name, index=index):
                    self.rejected(module, code)
        self.rejected({**self.design(), "name": "a\0"}, "E_IR_SCHEMA_INVALID")

    def test_sizes(self):
        module = self.design()
        for node in module["graph"]["nodes"]:
            for port in node["data"]["inputPorts"] + node["data"]["outputPorts"]:
                port["signal"]["type"]["scalar"] = {"kind": "fixed", "signed": True, "width": 8, "fractionWidth": 8193}
        self.rejected(module, "E_IR_PORT_INVALID")
        module = self.design()
        for _ in range(49):
            module = inside_subsystem(module)
        self.rejected(module, "E_IR_SCHEMA_INVALID")

    def test_incomplete_blocks(self):
        module = inside_subsystem(self.design())
        del module["graph"]["nodes"][-1]["data"]["graph"]
        self.rejected(module, "E_IR_SCHEMA_INVALID")
        module = self.design("fir")
        self.unit(module)["params"].append(7)
        self.rejected(module, "E_BLOCK_PARAMETER_INVALID")

    def test_request_bodies(self):
        for route in ("validate/", "generate-hdl/", "simulate/batch", "simulate/amaranth"):
            for body in (b"5", b"null", b"[]", b"{", b"{}"):
                response = internal_client().post(f"/api/{route}", data=body, content_type="application/json")
                self.assertEqual(response.status_code, 400, (route, body))

    def test_names_that_python_or_the_trace_would_misread(self):
        for name in ("\u00e9", "\u5165\u529b", "_", "__x", "flow-origin []"):
            module = self.design("realImagToComplex")
            next(node for node in module["graph"]["nodes"] if node["data"]["id"] == "outPort")["data"]["name"] = name
            module["graph"]["nodes"][2]["data"]["name"] = "flow-origin []" if name != "flow-origin []" else "unit"
            for design in (module, inside_subsystem(module)):
                with self.subTest(name=name):
                    for route in ("generate-hdl/", "simulate/batch"):
                        response = internal_client().post(f"/api/{route}", json={"module": design, "inputs": {}, "clocks": 1})
                        self.assertEqual(response.status_code, 200, (route, str(response.json)[:400]))


def inside_subsystem(module):
    """Wrap a design in one subsystem that has the same ports."""
    inner = module["graph"]
    outer = {"nodes": [], "edges": []}
    data = {"id": "module", "name": "inner", "params": [], "graph": inner, "inputPorts": [], "outputPorts": []}
    for node in inner["nodes"]:
        kind = node["data"]["id"]
        if kind not in ("inPort", "outPort"):
            continue
        source = kind == "inPort"
        port = node["data"]["outputPorts" if source else "inputPorts"][0]
        data["inputPorts" if source else "outputPorts"].append(
            {**port, "id": node["id"], "name": node["id"], "boundaryRef": {"nodeId": node["id"], "portId": port["id"]}})
        outer["nodes"].append(copy.deepcopy(node))
        ends = ((node["id"], port["id"]), ("inner", node["id"]))
        (start, first), (end, last) = ends if source else ends[::-1]
        outer["edges"].append({"id": f"e_{node['id']}", "type": "default", "source": start, "sourceHandle": first,
                               "target": end, "targetHandle": last})
    outer["nodes"].append({"id": "inner", "type": "defaultNode", "position": {"x": 0, "y": 0}, "data": data})
    return {**module, "graph": outer}


for _kind in REFERENCES:
    setattr(Malformed, f"test_{_kind}", lambda self, kind=_kind: [self.check(kind, nested) for nested in (False, True)])


if __name__ == "__main__":
    unittest.main()

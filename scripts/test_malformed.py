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
from test_references import References

JUNK = [None, "", "abc", -1, 0, 1, 2, 1 << 70, 1.5, True, [], [1], {}, {"id": "x"}]
ROUNDS = 8


def places(value, path=()):
    """Every key and index in a document."""
    items = value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ()
    for key, child in items:
        yield (*path, key)
        yield from places(child, (*path, key))


def damage(rng, module):
    module = copy.deepcopy(module)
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
        parent[key] = copy.deepcopy(rng.choice(JUNK))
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
            with self.subTest(kind=kind, nested=nested, change=change):
                response = client.post("/api/validate/", json={"module": damaged})
                if response.status_code == 200 and response.json.get("success", True):
                    response = client.post("/api/generate-hdl/", json={"module": damaged})
                    self.assertEqual(response.status_code, 200, str(response.json)[:600])
                else:
                    self.assertIn(response.status_code, (200, 400, 422), str(response.json)[:600])
                    self.assertTrue(response.json.get("diagnostics") or response.json.get("error"), response.json)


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

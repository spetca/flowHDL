"""Combinational dependencies shared by validation and HDL lowering."""

from collections import deque

from flow_compiler.block_contracts import block_breaks_combinational_path


# Primitives have a single dependency vertex. A subsystem has separate vertices
# for each port so a register in one path cannot conceal or create another loop.
Vertex = tuple[str, str, str]
Adjacency = dict[Vertex, list[Vertex]]


def _reachable(adjacency: Adjacency, start: Vertex) -> set[Vertex]:
    pending, seen = [start], {start}
    while pending:
        for child in adjacency[pending.pop()]:
            if child not in seen:
                seen.add(child)
                pending.append(child)
    return seen


def _dependency_graph(nodes: list, edges: list) -> Adjacency:
    adjacency: Adjacency = {}
    registered = set()
    interfaces = set()

    def vertex(node_id, direction, port):
        if node_id in interfaces:
            return node_id, direction, port
        return node_id, "", ""

    for node in nodes:
        nid, data = node["id"], node["data"]
        graph = data.get("graph")
        if graph is not None or data["id"] in ("inPort", "outPort"):
            interfaces.add(nid)
        if nid in interfaces and (data.get("inputPorts") or data.get("outputPorts")):
            for collection in ("inputPorts", "outputPorts"):
                for port in data.get(collection, []):
                    adjacency[vertex(nid, collection, port["id"])] = []
        else:
            adjacency[nid, "", ""] = []

        if graph is None:
            if block_breaks_combinational_path(data):
                registered.add(nid)
            continue

        # Only connect outer ports when the corresponding inner boundaries are
        # connected without crossing a register. Port order is immaterial.
        inner = _dependency_graph(graph["nodes"], graph["edges"])
        for source in data.get("inputPorts", []):
            ref = source["boundaryRef"]
            reached = _reachable(inner, (ref["nodeId"], "outputPorts", ref["portId"]))
            for target in data.get("outputPorts", []):
                ref = target["boundaryRef"]
                if (ref["nodeId"], "inputPorts", ref["portId"]) in reached:
                    adjacency[nid, "inputPorts", source["id"]].append((nid, "outputPorts", target["id"]))

    for edge in edges:
        if edge["source"] not in registered:
            source = vertex(edge["source"], "outputPorts", edge["sourceHandle"])
            target = vertex(edge["target"], "inputPorts", edge["targetHandle"])
            adjacency[source].append(target)
    return adjacency


def topological_sort(nodes: list, edges: list) -> list[str]:
    """Order vertices, then emit each block once. Child objects are declared before wiring."""
    adjacency = _dependency_graph(nodes, edges)
    in_degree = dict.fromkeys(adjacency, 0)
    for neighbors in adjacency.values():
        for neighbor in neighbors:
            in_degree[neighbor] += 1
    queue = deque(vertex for vertex in adjacency if not in_degree[vertex])
    order = []
    while queue:
        vertex = queue.popleft()
        order.append(vertex[0])
        for neighbor in adjacency[vertex]:
            in_degree[neighbor] -= 1
            if not in_degree[neighbor]:
                queue.append(neighbor)
    if len(order) != len(adjacency):
        raise ValueError("Graph has a combinational cycle — cannot generate HDL")
    return list(dict.fromkeys(order))


def strong_components(adjacency: dict) -> list[tuple[list, bool]]:
    """Strongly connected vertices, drivers first, each with whether it forms a loop. Chains can be any length."""
    reverse = {vertex: [] for vertex in adjacency}
    for source, neighbors in adjacency.items():
        for target in neighbors:
            reverse[target].append(source)

    # Iterative Kosaraju pass. Mark on descent to preserve DFS finishing order.
    seen, finished = set(), []
    for root in adjacency:
        if root in seen:
            continue
        stack = [(root, iter(adjacency[root]))]
        seen.add(root)
        while stack:
            vertex, children = stack[-1]
            child = next(children, None)
            if child is None:
                finished.append(vertex)
                stack.pop()
            elif child not in seen:
                seen.add(child)
                stack.append((child, iter(adjacency[child])))

    components = []
    while finished:
        root = finished.pop()
        if root not in seen:
            continue
        seen.remove(root)
        members = [root]
        for vertex in members:
            for source in reverse[vertex]:
                if source in seen:
                    seen.remove(source)
                    members.append(source)
        components.append((members, len(members) > 1 or root in adjacency[root]))
    return components


def combinational_cycles(nodes: list, edges: list) -> list[list[str]]:
    """Return the blocks of each combinational loop in node order."""
    order = {node["id"]: i for i, node in enumerate(nodes)}
    loops = [sorted({vertex[0] for vertex in members}, key=order.get)
             for members, cyclic in strong_components(_dependency_graph(nodes, edges)) if cyclic]
    return sorted(loops, key=lambda group: order[group[0]])

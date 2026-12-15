"""Graph analyses shared by validation and HDL lowering."""

from collections import deque

from app.services.block_contracts import block_breaks_combinational_path


def _dependency_graph(nodes: list, edges: list) -> tuple[dict[str, list[str]], dict[str, int]]:
    node_ids = {node["id"] for node in nodes}
    registered = {
        node["id"] for node in nodes
        if block_breaks_combinational_path(node.get("data", {}))
    }
    adjacency: dict[str, list[str]] = {node["id"]: [] for node in nodes}
    in_degree = {node["id"]: 0 for node in nodes}
    for edge in edges:
        source, target = edge.get("source"), edge.get("target")
        if source in node_ids and target in node_ids and source not in registered:
            adjacency[source].append(target)
            in_degree[target] += 1
    return adjacency, in_degree


def topological_sort(nodes: list, edges: list) -> list[str]:
    """Return dependency order, accepting feedback only across registered outputs."""
    adjacency, in_degree = _dependency_graph(nodes, edges)
    queue = deque(node["id"] for node in nodes if in_degree[node["id"]] == 0)
    order = []
    while queue:
        node_id = queue.popleft()
        order.append(node_id)
        for neighbor in adjacency[node_id]:
            in_degree[neighbor] -= 1
            if in_degree[neighbor] == 0:
                queue.append(neighbor)
    if len(order) != len(nodes):
        raise ValueError("Graph has a combinational cycle — cannot generate HDL")
    return order


def combinational_cycles(nodes: list, edges: list) -> list[list[str]]:
    """Return deterministic strongly connected components that form cycles."""
    adjacency, _ = _dependency_graph(nodes, edges)
    order = {node["id"]: position for position, node in enumerate(nodes)}
    next_index = 0
    indices: dict[str, int] = {}
    lowlinks: dict[str, int] = {}
    stack: list[str] = []
    on_stack: set[str] = set()
    components: list[list[str]] = []

    def visit(node_id: str) -> None:
        nonlocal next_index
        indices[node_id] = next_index
        lowlinks[node_id] = next_index
        next_index += 1
        stack.append(node_id)
        on_stack.add(node_id)

        for neighbor in adjacency[node_id]:
            if neighbor not in indices:
                visit(neighbor)
                lowlinks[node_id] = min(lowlinks[node_id], lowlinks[neighbor])
            elif neighbor in on_stack:
                lowlinks[node_id] = min(lowlinks[node_id], indices[neighbor])

        if lowlinks[node_id] != indices[node_id]:
            return
        component = []
        while True:
            member = stack.pop()
            on_stack.remove(member)
            component.append(member)
            if member == node_id:
                break
        component.sort(key=order.get)
        if len(component) > 1 or node_id in adjacency[node_id]:
            components.append(component)

    for node in nodes:
        if node["id"] not in indices:
            visit(node["id"])
    components.sort(key=lambda component: order[component[0]])
    return components

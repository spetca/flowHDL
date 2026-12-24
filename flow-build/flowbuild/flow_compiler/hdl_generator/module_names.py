"""Readable export-only module identities; never change probe or state keys."""
import hashlib

from ..graph_utils import sanitize_identifier, subsystem_identifier


def instance_display_paths(module):
    result = {}

    def visit(nodes, physical=(), display=()):
        for node in nodes:
            data = node['data']
            human = (*display, data.get('name') or node['id'])
            if isinstance(data.get('graph'), dict):
                child = (*physical, subsystem_identifier(node['id']))
                result['.'.join(child)] = human
                visit(data['graph'].get('nodes', []), child, human)
            elif data.get('id') in {'rom', 'ram', 'simpleDualRAM', 'dualRAM', 'trueDualRAM'}:
                child = (*physical, '_' + data['id'] + '_' + sanitize_identifier(node['id']))
                result['.'.join(child)] = human

    visit(module.get('graph', {}).get('nodes', []))
    return result


def readable_module_names(names, module, reserved=(), top_name='top'):
    """Short path hash plus explicit allocation: hash collisions cannot overwrite files.

    This names distinct converted definitions, not semantic deduplication. Context
    optimization can give otherwise identical blocks different child interfaces.
    """
    paths = instance_display_paths(module)
    used = {name.casefold() for name in [*names, *reserved]}
    renames = {}
    prefix = '\\' + top_name + '.'
    for original in sorted(names):
        if not original.startswith(prefix):
            continue
        path = original[len(prefix):]
        ancestor = next((key for key in sorted(paths, key=len, reverse=True)
                         if path == key or path.startswith(key + '.')), None)
        parts = list(paths[ancestor]) if ancestor else []
        tail = path[len(ancestor):].strip('.') if ancestor else path
        if tail:
            parts.extend(tail.split('.'))
        base = sanitize_identifier('_'.join(parts)).strip('_')[:80] or 'module'
        # Re-sanitize after stripping leading underscores (a numeric name needs one).
        base = sanitize_identifier(base)
        suffix = hashlib.sha256(original.encode('utf-8')).hexdigest()[:8]
        candidate = f'{base}_{suffix}'
        index = 2
        while candidate.casefold() in used:
            candidate = f'{base}_{suffix}_{index}'
            index += 1
        used.add(candidate.casefold())
        renames[original] = candidate
    return renames

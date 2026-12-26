"""The blocks that a design can use: how the editor creates each one, and its reference text.

``scripts/block-library.mjs`` writes the file from the editor's own block classes and help pages.
"""
from functools import lru_cache
import json

from flow_compiler.block_contracts import schema_path


@lru_cache(maxsize=1)
def block_library() -> dict:
    return json.loads(schema_path("block-library.v1.json").read_text(encoding="utf-8"))

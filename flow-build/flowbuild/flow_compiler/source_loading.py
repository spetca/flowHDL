"""Import the Amaranth source that the generator writes."""
import importlib.util
from pathlib import Path
import re
import tempfile


def load_design_class(source: str, class_name: str):
    """Load generated source with its top class renamed, and return the class and the file it came from.

    Amaranth keys some caches by class name, so callers choose a name that is unique to the hardware or the run.
    """
    matches = list(re.finditer(r"(?m)^class (\w+)\(Elaboratable\):", source))
    if not matches:
        raise ValueError("The generated source contains no hardware class")
    top = matches[-1]
    source = source[:top.start()] + f"class {class_name}(Elaboratable):" + source[top.end():]
    with tempfile.TemporaryDirectory(prefix="flow-model-") as directory:
        path = Path(directory) / "model.py"
        path.write_text(source, encoding="utf-8")
        spec = importlib.util.spec_from_file_location(class_name, path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return getattr(module, class_name), str(path)

"""Convert a validated design to Amaranth source and Verilog files."""
import os
import re
import uuid

from amaranth.back.verilog import convert

from flow_compiler.graph_utils import sanitize_identifier
from flow_compiler.hdl_generator import generate_validated_amaranth
from flow_compiler.hdl_generator.module_names import readable_module_names
from flow_compiler.hdl_generator.rtl_trace import instance_paths, python_origins, trace_file
from flow_compiler.source_loading import load_design_class


class VerilogConversionError(RuntimeError):
    """The graph is valid, but its generated hardware could not be converted to Verilog."""

    def __init__(self, cause: Exception | str):
        super().__init__(f"Verilog conversion failed: {str(cause) or type(cause).__name__}")
        self.diagnostics = [{"code": "E_VERILOG_CONVERSION", "severity": "error", "message": str(self)}]


def _module_name(verilog: str) -> str | None:
    """Return the first module name from a Verilog source string."""
    m = re.search(r'(?m)^\s*(?:\(\*[^*]*\*\)\s*)*module\s+(\\\S+|[^\s(]+)\s*\(', verilog)
    return m.group(1) if m else None


def verilog_files(source: str, module: dict, *, reserved_names: tuple[str, ...] = ()) -> list[dict]:
    """
    Partition one complete conversion into files with scoped module names.
    Child interfaces are those produced in context, not independently rebuilt.
    """
    module_name = design_name(module)
    try:
        cls, path = load_design_class(source, f"FlowGen_{uuid.uuid4().hex[:8]}")
        # Partition one conversion, retaining its exact optimized child interfaces.
        # Independently converting each child can choose different port aliases
        # (e.g. sum_dout_0 versus inner_y), yielding invalid parent instantiations.
        dut = cls()
        top_verilog = convert(dut, ports=dut.ports(), name=module_name)
    except Exception as e:
        raise VerilogConversionError(e) from e

    *complete, remainder = re.split(r'(?m)^endmodule\s*$', top_verilog)
    if re.search(r'(?m)^module\s+', remainder):
        raise VerilogConversionError("the converter returned an unfinished module")
    blocks = [block + "\nendmodule\n" for block in complete if re.search(r'(?m)^module\s+', block)]
    # A single-port header may end immediately before a Yosys (* attribute *).
    # Stop at the opening parenthesis, even without whitespace after the name.
    names = [_module_name(block) for block in blocks]
    if None in names:
        raise VerilogConversionError("could not parse an exported module header")
    if module_name not in [name.lstrip("\\") for name in names]:
        raise VerilogConversionError(f"the export does not contain the top-level module '{module_name}'")
    renames = readable_module_names(names, module, reserved=[module_name, *reserved_names], top_name=module_name)
    origins = python_origins(source)
    instances, scopes = instance_paths(module)
    prefix = "\\" + module_name + "."
    files = []
    for name, block in zip(names, blocks):
        for old, new in renames.items():
            # Escaped Verilog identifiers end at whitespace; do not replace
            # prefix matches in nested paths or similarly named signals.
            block = re.sub(re.escape(old) + r'(?=\s)', lambda _: new, block)
        filename = module_name if name.lstrip('\\') == module_name else renames.get(name, sanitize_identifier(name))
        scope = name[len(prefix):] if name.startswith(prefix) else ""
        block, trace = trace_file(block, origins, path, module_name + ".py",
                                  instances.get(scope), scopes.get(scope, {}))
        files.append({"filename": f"{filename}.v", "content": block, "trace": trace})
    return share_identical_modules(files)


# A name with a number from Yosys. After a dot it is a port of a child, which must stay as it is.
GENERATED = re.compile(r'(?<!\.)\\\S*\$\d+(?=[\s,)])')


def _definition(content: str, name: str) -> str:
    """
    What a module does: its text without its own name, the notes on where each line came from, and the numbers
    that Yosys counts across the whole design. A port keeps its number, because the parent connects it by name.
    """
    content = re.sub(r'\(\* (?:src|\\amaranth\.hierarchy) = "[^"\n]*" \*\)', "", content)
    content = re.sub(r'(?m)^(module\s+)' + re.escape(name) + r'(?=\s*\()', r'\1', content, count=1)
    header = re.search(r'(?m)^module\b[^;]*;', content)
    ports = set(GENERATED.findall(header[0])) if header else set()
    numbers: dict[str, int] = {}

    def renumbered(found):
        token = found[0]
        return token if token in ports else f"{token.rpartition('$')[0]}$#{numbers.setdefault(token, len(numbers))}"

    return GENERATED.sub(renumbered, content)


def share_identical_modules(files: list[dict]) -> list[dict]:
    """
    Let instances with the same hardware use one module, and keep the first one's file.

    This compares converted modules, not graphs. Yosys can give one graph a different interface in another place,
    and then both modules stay. Modules can become equal once their children are shared, so repeat until none do.
    """
    while True:
        first, replaced = {}, {}
        for file in files:
            name = file["filename"].removesuffix(".v")
            kept = first.setdefault(_definition(file["content"], name), file)
            if kept is file:
                continue
            replaced[name] = kept["filename"].removesuffix(".v")
            # A line of the shared module stands for the same block in every instance.
            kept["trace"] = [*kept["trace"], *(entry for entry in file["trace"])]
        if not replaced:
            break
        pattern = re.compile(r'(?m)^(\s*)(' + "|".join(map(re.escape, replaced)) + r')(?=\s+(?:\\\S+|\w+)\s*\()')
        files = [{**file, "content": pattern.sub(lambda found: found[1] + replaced[found[2]], file["content"])}
                 for file in files if file["filename"].removesuffix(".v") not in replaced]
        left = re.compile(r'\b(?:' + "|".join(map(re.escape, replaced)) + r')\b')
        if any(left.search(file["content"]) for file in files):
            raise VerilogConversionError("a shared module is still used under its old name")
    for file in files:
        file["trace"].sort(key=lambda entry: entry["line"])
    return files


def design_name(module: dict) -> str:
    """The name of the top Verilog module and of the exported files."""
    return sanitize_identifier(module.get("name", "flow_module"))


def generate_files(module: dict) -> list[dict]:
    """Export a validated design: Amaranth source first, then Verilog, then any user HDL it instantiates."""
    source, extra_files, _, _ = generate_validated_amaranth(module)
    # Two instances of one black box share its source file.
    user_files = {}
    for file in extra_files:
        if user_files.setdefault(file["filename"], file)["content"] != file["content"]:
            raise ValueError(f"Two black boxes supply different HDL for '{file['filename']}'")
    reserved = tuple(os.path.splitext(name)[0] for name in user_files)
    files = [{"filename": f"{design_name(module)}.py", "content": source},
             *verilog_files(source, module, reserved_names=reserved), *user_files.values()]
    # Windows and macOS treat names that differ only by case as one file.
    names = [file["filename"].casefold() for file in files]
    for file, name in zip(files, names):
        if names.count(name) > 1:
            raise ValueError(f"Two exported modules need the file '{file['filename']}'. Rename the design or a black box")
    return files

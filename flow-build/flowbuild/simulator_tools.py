"""One tool inventory for setup, the editor and the RTL replay worker."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import sys

SIMULATORS = {"icarus": ("iverilog", "vvp"), "verilator": ("verilator", "make"),
              "questa": ("vsim", "vlog", "vlib")}


def add_tool_paths():
    paths = []
    if sys.platform == "darwin":
        paths = [Path("/opt/homebrew/bin"), Path("/usr/local/bin")]
    elif os.name == "nt":
        paths = [Path(os.environ.get("SystemDrive", "C:") + "/iverilog/bin"),
                 Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "iverilog/bin"]
    current = os.get_exec_path()
    extra = [str(path) for path in paths if path.is_dir() and str(path) not in current]
    if extra:
        os.environ["PATH"] = os.pathsep.join(current + extra)


def inventory():
    missing = {name: [tool for tool in tools if not shutil.which(tool)]
               for name, tools in SIMULATORS.items()}
    if not any(shutil.which(tool) for tool in ("c++", "g++", "clang++")):
        missing["verilator"].append("C++ compiler")
    return {"cocotb": importlib.util.find_spec("cocotb") is not None, "missing": missing}


if __name__ == "__main__":
    add_tool_paths()
    print(json.dumps(inventory()))

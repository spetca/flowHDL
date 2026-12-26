"""Prepare a clean app directory and private Python installation for electron-builder."""
from pathlib import Path
import sys
import shutil
import subprocess
import json
import os

root = Path.cwd()
frontend = root / "flow-hdl"
stage = Path(sys.argv[1]).resolve()
app = stage / "app"
runtime = stage / "runtime"
python = runtime / "python"
uv = sys.argv[2]
version = "3.11.14"
subprocess.run([uv, "python", "install", version, "--no-bin"], check=True)
exe = Path(subprocess.check_output([uv, "python", "find", "--managed-python", version],
                                   text=True).strip()).resolve()
source = exe.parent if os.name == "nt" else exe.parent.parent
if (source / "pyvenv.cfg").exists():
    raise RuntimeError("Expected a standalone Python runtime")
shutil.copytree(source, python, symlinks=os.name != "nt",
                ignore=shutil.ignore_patterns("__pycache__", "*.pyc", "site-packages", "EXTERNALLY-MANAGED"))
if sys.platform == "darwin":
    # uv also embeds the installation directory in the Mach-O library ID.
    lib = python / "lib/libpython3.11.dylib"
    subprocess.run(["install_name_tool", "-id", "@rpath/" + lib.name, lib], check=True)
    subprocess.run(["codesign", "--force", "--sign", "-", lib], check=True)
    if os.fsencode(source) in lib.read_bytes():
        raise RuntimeError("Build path remains in Python library")
# uv rewrites CPython's build paths at install time. Relocate them at import
# so sysconfig follows the installed app without shipping the builder's home.
for config in python.glob("lib/python*/_sysconfigdata_*.py"):
    text = config.read_text()
    if str(source) in text:
        text = text.replace(str(source), "@FLOW_PYTHON@")
        text += """
import sys
for key, value in build_time_vars.items():
    if isinstance(value, str):
        build_time_vars[key] = value.replace("@FLOW_PYTHON@", sys.base_prefix)
"""
        config.write_text(text)
interp = python / ("python.exe" if os.name == "nt" else "bin/python3")
packages = python / ("Lib/site-packages" if os.name == "nt" else "lib/python3.11/site-packages")
subprocess.run([uv, "pip", "install", "--python", interp, "--target", packages,
                "--no-cache", "--link-mode", "copy", "--only-binary", ":all:", "--require-hashes",
                "-r", "scripts/native/runtime.txt"], check=True)
# Generated command wrappers contain the build machine's absolute interpreter path.
for name in ("bin", "Scripts"):
    if (packages / name).exists():
        shutil.rmtree(packages / name)
subprocess.run([interp, "-I", "-B", "-c",
    "import flask, flask_cors, requests, numpy, psutil, scipy, amaranth, amaranth_yosys, cocotb, cocotb_tools.runner"],
    check=True)
for path in subprocess.check_output(["git", "ls-files", "-co", "--exclude-standard", "-z", "flow-build/flowbuild"]).decode().split("\0"):
    if path and path.endswith((".py", ".html")):
        dest = runtime / "backend" / Path(path).relative_to("flow-build")
        dest.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(path, dest)
# The flow command. It finds the folders above from its own place.
(runtime / "bin").mkdir()
shutil.copy(Path("flow-build/bin") / ("flow.cmd" if os.name == "nt" else "flow"), runtime / "bin")
(runtime / "schemas").mkdir()
for name in ("block-contracts.v1.json", "block-library.v1.json", "synthesis-targets.v1.json"):
    shutil.copyfile(Path("schemas") / name, runtime / "schemas" / name)
for name in ("LICENSE", "NOTICE", "FLOW_CLI.md"):
    shutil.copyfile(name, runtime / name)
shutil.copytree("third_party/notices", runtime / "third_party/notices")
shutil.copytree(frontend / "dist", app / "dist", ignore=shutil.ignore_patterns("*.map", "surfer.js", "surfer_bg.wasm"))
(app / "dist-electron").mkdir()
for name in ("main.js", "preload.js"):
    shutil.copyfile(frontend / "dist-electron" / name, app / "dist-electron" / name)
metadata = json.loads((frontend / "package.json").read_text())
manifest = {key: metadata[key] for key in ("name", "version", "type", "main", "license")}
manifest.update(homepage="https://flowhdl.org/", author="FlowHDL", description="Graph based HDL design and verification")
(app / "package.json").write_text(json.dumps(manifest))
pty = frontend / "node_modules/node-pty"
target = runtime / "node-pty"
shutil.copytree(pty / "lib", target / "lib", ignore=shutil.ignore_patterns("*.map", "*test*"))
for name in ("package.json", "LICENSE"):
    shutil.copyfile(pty / name, target / name)
platform = sys.argv[3]
native = "build/Release" if platform.startswith("linux") else "prebuilds/" + platform
if native.startswith("build"):
    (target / native).mkdir(parents=True)
    shutil.copyfile(pty / native / "pty.node", target / native / "pty.node")
else:
    shutil.copytree(pty / native, target / native, ignore=shutil.ignore_patterns("*.pdb"))

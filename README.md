# FlowHDL

Design digital circuits on a graph, test them in Python and generate Verilog.

## Run from source

Use Node.js 24 and Python 3.11. From the repository root on macOS or Linux, run

```sh
python3.11 -m venv flow-build/.venv
flow-build/.venv/bin/python -m pip install -r scripts/requirements-runtime.in
npm ci --prefix flow-hdl
npm run dev --prefix flow-hdl
```

On Windows, create the environment with `py -3.11 -m venv flow-build/.venv` and use
`flow-build\.venv\Scripts\python.exe` for the installation command. The npm commands are the same.

Leave the terminal open while you work. Run only trusted Python testbenches.
To check the editor and build the local Electron app, run

```sh
npm run typecheck --prefix flow-hdl
npm run build --prefix flow-hdl
npm run electron:preview --prefix flow-hdl
```

This source build uses the local Python environment. It does not produce an installer.

## Optional tools

For RTL replay, install `scripts/requirements-cosim.txt` in the same Python environment
and install Icarus Verilog or Verilator separately. Run a Python test, open Results
and select Check RTL.

The waveform viewer uses Surfer. Its compiled assets are excluded from Git.
For a local build, run `python3 scripts/install-surfer.py /path/to/viewer` before
starting or building the editor. The folder must contain the exact upstream
`surfer.js` and `surfer_bg.wasm` recorded in
[the viewer manifest](flow-hdl/public/vendor/surfer/PROVENANCE.json).
The original artifact link may have expired. Without these files you can still
export VCD recordings for an external viewer.

## License

FlowHDL's project-owned source is licensed under [MPL-2.0](LICENSE).
See [NOTICE](NOTICE) for the scope of this license and generated HDL.
Dependencies retain their own terms. Surfer is licensed under
[EUPL-1.2](flow-hdl/public/vendor/surfer/LICENSE-EUPL-1.2.txt).
The [supplemental notices](third_party/notices/manifest.json) identify their upstream sources.
Review the licenses and source availability of the components in any build before distributing it.

External code contributions are currently closed.

## Website

Open `site/index.html` or serve the static files in `site/`. The app lives in
`flow-hdl/` and starts the Python backend in `flow-build/`. The site and editor
use the block definitions in `schemas/`. Run `node --experimental-strip-types scripts/site-library.mjs`
after changing the library. The site uses [Departure Mono](site/media/DepartureMono-LICENSE.txt)
under the SIL Open Font License.

## Continuous integration

GitHub Actions runs on pushes and pull requests. You can also select **Flow checks**
in Actions and choose **Run workflow**. The desktop jobs launch the compiled editor
on Windows, Linux and both Intel and Apple silicon Macs. They run the DDS testbench
for 2,000 clocks and open the generated Verilog beside the graph. The Linux job
also checks both outputs with Icarus Verilog and cocotb.

After building, run `npm run smoke --prefix flow-hdl` to repeat the desktop check.
Append `-- --rtl` to include the optional Icarus replay. On headless Linux use
`xvfb-run -a` before the npm command. These checks use a source checkout and local
Python environment. Installer and bundled runtime qualification are separate.

The website job checks the block catalog and exercises the site in headless Chrome
at four screen widths. Set `FLOW_CHROME` to the Chrome executable and run
`node scripts/site-smoke.mjs` to repeat it locally.

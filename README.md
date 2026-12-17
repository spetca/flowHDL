# FlowHDL

Flow is an open-source graphical HDL design and verification environment.

Build a circuit from primitives such as adders and registers, or use your own
modules. Write your testbenches in pure Python and see every result in one
place. If a test fails, step through its recorded signals clock by clock and
watch the values change on the graph.

Flow compiles each graph to an [Amaranth](https://amaranth-lang.org/) model
and generates synthesizable Verilog. During co-simulation,
[cocotb](https://www.cocotb.org/) checks the Verilog against the model
cycle by cycle.

In short, Flow is an open-source alternative to MATLAB®, Simulink®, and
HDL Coder™ for graph-based HDL design. Flow is independent of MathWorks.

[Get started](#getting-started) · [Quick start](#flow-quick-start) · [Examples](EXAMPLES.md) · [GitHub Actions](#continuous-integration)

![Flow showing live values on the wires of a frequency translator](site/media/vectors.png)

## Getting started

### Run from source on macOS, Windows or Linux

Download the source ZIP and extract it, or clone the repository. Install
[Node.js 24](https://nodejs.org/). Open a terminal in the folder that contains
this README and run

```sh
npm start
```

The first launch installs the editor dependencies and creates a Python 3.11
environment in `flow-build/.venv`. It includes cocotb. If neither Python 3.11
nor uv is available, setup downloads a checksum-verified copy of uv to install
Python. Leave the terminal open while you work. Python testbenches run with your account permissions. Only run code you trust.

Flow detects Icarus Verilog, Verilator and QuestaSim. If none are found, setup
offers to install Icarus through Homebrew, WinGet, apt or dnf. Review the command
before accepting. You can decline and still run the Python hardware model.
For an existing custom toolchain, put its executables on PATH before opening Flow.
QuestaSim requires your own license and is experimental.

Run `npm run setup` to check the installation without launching the editor.
Use `npm run setup -- --skip-install` to skip the system simulator prompt.
Run `npm run verify` to build the app and check the frequency translator example against Icarus.

### Opening an unsigned DMG on macOS

The source ZIP contains code. The current GitHub workflow does not produce
a DMG. If you received a separate Mac disk image, verify its source and
compare its SHA-256 checksum with a trusted release checksum before opening it.

1. Open the DMG in Finder. Drag the Flow app to **Applications** and eject the disk image.
2. Open Flow from **Applications**. If macOS cannot verify the developer,
   dismiss the alert.
3. If you trust the build, open **System Settings → Privacy & Security**.
   Scroll down to **Security** and choose **Open Anyway** for Flow.
   Confirm the prompt and authenticate if asked.

If macOS says the app is damaged or will harm your computer, stop and get
a fresh copy from a trusted source. Leave Gatekeeper enabled. See
[Apple’s guide to opening apps on Mac](https://support.apple.com/en-us/102445).

## Flow Quick Start

Open **Examples → frequency_translator**. Choose **Save copy** to keep
your changes. We’ll use this circuit to shift the frequency of a complex signal.

### Follow the flowgraph

![Input x and the NCO feed the mixer, which drives output y](site/media/graph.png)

The `nco` block contains its own flowgraph. Open it to see how the oscillator
works. Back in the top-level graph, the mixer multiplies `x` by the oscillator
output. The product goes to `y`. The `lo` port lets you check the oscillator alone.

$$
y[n] = x[n] e^{j(2\pi \frac{\Delta f}{f_s} n + \phi)}
$$

The `tuning` word sets the frequency shift $\Delta f$ relative to the sample
rate $f_s$. The `phase_offset` word sets the starting phase $\phi$.

### Try a few inputs

Open **Vectors** to try a short sequence without writing a testbench.
Enter samples for `x` and set the oscillator inputs. Click **Step 1 clock**
to see the values on the wires.

<details>
<summary>Which clock do the values represent?</summary>


In Vectors, **Step 1 clock** shows the next input with the register values
from the start of that sample. It advances the hardware once. For a delay
of one clock initialized to zero, inputs `2, 4, -3` give outputs `0, 2, 4`.
Combinational blocks respond to their current inputs in the same sample.

To compare a step with Python or RTL, expand **Clock controls and VCD**.
Select **Inspect registered values** to see what the registers captured on
that rising edge. This keeps the clock unchanged. The next step returns to
the usual sample view. Run vector and stepped plots always use the sample view.

</details>

### Run a Python testbench

Open **Testbench → translate**. Each key in `inputs` names a port on the
graph. Flow drives one sample per clock. The two `np.full` calls hold the
oscillator settings constant while `x` changes.

```python
inputs = {
    "x": x_raw,
    "tuning": np.full(count, tuning_word),
    "phase_offset": np.full(count, phase_word),
}
run = sim.simulate(inputs, units="raw")
y = run["y"]
```

Click **Run**. In **Results**, expand the test and open **Plots** to compare
the input tone with the shifted output.

![Input and output of the frequency translator](site/media/plots.png)

### Inspect a clock on the graph

Open **Results → Signals** and enter a clock number. Choose **Show on graph**.
Use **Previous** and **Next** to move one clock at a time, or drag the timeline.
This works when the test recorded a capture and the current graph still matches it.

Open the VCD in the same row to inspect several signals at once.
The integrated waveform viewer requires [Surfer](#optional-tools).

### Check the Verilog

Click **Show HDL** and select `mixer` to highlight its Verilog. Click a linked
line of code to find the corresponding block.

![Flowgraph and generated Verilog side by side](site/media/verilog.png)

In **Results**, choose a simulator and click **Run all with co-simulation**.
Flow replays the captured inputs and resets against the exported Verilog.
The **RTL** column shows whether each test matched the model. Open
**Simulator output** to see the live log.

## Starter projects

Open **Examples** on the welcome screen. Each project includes Python testbenches.
Save a copy to keep your changes.

| Example | First test to read | What to check |
| --- | --- | --- |
| `boxcar_moving_sum` | `impulse` | Follow one input sample through an eight-clock window. |
| `frequency_translator` | `translate` | Check the output frequency and starting phase against the input and NCO settings. |
| `channel_fir30` | `tone_comb` | Measure which tones pass through a 30-tap complex FIR. |

In `tone_comb`, the orange line shows the measured impulse response scaled to
one input tone. Compare each filtered stem with the curve at that frequency.

The FIR tests also check the impulse response and compare hardware samples with SciPy.
Use `broadband_noise` to measure noise rejection across a band. Try `weak_signal`
to see whether the filter recovers a tone next to a much stronger interferer.

## Full example catalog

Browse [all source graphs](EXAMPLES.md). Download a JSON file or clone the repository.
In Flow, choose **Open Project** and select the JSON file in `flow-hdl/public/coreModules`.
The graph opens with its Python tests. Save your work as a separate `.flow` project.

The module library still includes the other designs. To debug the full example
catalog from source, set `VITE_FLOW_ALL_EXAMPLES=1` in your environment and run
`npm run dev --prefix flow-hdl` after setup.

## Testbenches and RTL

Edit Python tests in **Testbench**. The project’s `.flow` file holds the editable
tests. After a run, Explorer shows the exact script that ran at
`sim/<test>/<test>.py` beside its `results/` folder. A rerun replaces that
pair. If you changed a saved artifact, Flow keeps the folder and writes the
new result to a numbered sibling.

Verilog exports go in `hdl/` along with the Amaranth source and the map
from Verilog lines to graph blocks. Flow can still read older `generated/`
exports and `runs/` folders.

Open Results to run all tests or choose **Run all with co-simulation**.
Flow runs tests in order and replays each capture with the selected simulator.
The Model column shows the Python test outcome. The RTL column shows whether
the exported Verilog produced the same outputs. A matching trace does not
prove that the design meets its specification.

Expand a test row to open Plots or Signals. Waveform files appear in the same row.
These shortcuts also work after reopening a saved project.

For RTL line coverage, select **Verilator** and enable **Coverage**.
Choose **Run all with co-simulation**. Click **Coverage report** in the top right to find
uncovered lines by Verilog file. Clearing the checkbox skips instrumentation on
future runs. Each new comparison replaces that test’s previous coverage.
Install the matching `verilator_coverage` utility on PATH. Each row shows how many
instrumented Verilog lines the test executed. The summary counts each line once
across current results from the same instrumented design. The test count shows
how many results contributed. Saved projects keep the counters in `sim/meta.json`.

A combinational design may have no instrumented lines. ROM initialization can
execute thousands of lines before the first input. Use assertions to check
behavior even when coverage is high. Icarus and QuestaSim report comparisons only.

**Check RTL** reuses the current capture. **Run + RTL** runs the test first.
**Matched · Current** means all captures matched and the recorded design,
test script and signal data are unchanged. This status describes the last
comparison with the named simulator. It does not track toolchain upgrades.
Use **Recheck RTL** to repeat the comparison. Saved projects keep comparison
details in `sim/meta.json`. Simulator output streams to the Results pane and
is kept in memory for the current session.

## Local builds

After setup, run

```sh
npm run typecheck --prefix flow-hdl
npm run build --prefix flow-hdl
npm run electron:preview --prefix flow-hdl
```

This source build uses the local Python environment. It does not produce an installer.

## Optional tools

The waveform viewer uses Surfer. Its compiled assets are excluded from Git.
For a local build, run `python3 scripts/install-surfer.py /path/to/viewer` before
starting or building the editor. The folder must contain the exact upstream
`surfer.js` and `surfer_bg.wasm` recorded in
[the viewer manifest](flow-hdl/public/vendor/surfer/PROVENANCE.json).
The original artifact link may have expired. Without these files you can still
export VCD recordings for an external viewer.

## License

MATLAB and Simulink are registered trademarks of The MathWorks, Inc.
HDL Coder is a trademark of The MathWorks, Inc.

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

[Flow checks](.github/workflows/check.yml) runs on pushes and pull requests
when GitHub Actions is enabled. To start it manually, choose **Actions → Flow checks → Run workflow**.

| Hosted runner | Architecture | Checks |
| --- | --- | --- |
| `macos-15` | Apple silicon | Desktop |
| `macos-15-intel` | Intel x64 | Desktop |
| `windows-2025` | x64 | Desktop |
| `ubuntu-22.04` | x64 | Desktop plus Icarus RTL replay and example regressions |
| `ubuntu-24.04` | x64 | Website and block catalog |

Each desktop job builds Flow from source and launches Electron. It runs the
frequency translator for 256 clocks and checks that the generated Verilog
links back to the graph. Only the Linux job runs RTL co-simulation in CI.
These jobs do not build or test installers or a bundled Python runtime.

To repeat the Linux regression checks locally after setup and build, run

```sh
node scripts/check_layouts.mjs
flow-build/.venv/bin/python scripts/check_parity.py out/captures
npm run smoke --prefix flow-hdl -- --wires "$PWD/out/captures"
flow-build/.venv/bin/python scripts/check_examples.py
```

The layout check detects overlapping blocks and routes through blocks, including
inside nested modules. Large examples open near the input circuitry. Use
**Overview** to see the entire graph or **Show inputs** to return to its ports.

The parity check compares eight single steps with continuous Amaranth runs on
each default primitive graph and bundled module. It checks exported Verilog
outputs before and after each rising edge. Electron opens each graph and
compares its raw output wire labels with the first three RTL samples.
The final check runs the full source collection of Python tests, including the downloadable
frequency translator, and replays their recorded inputs against the RTL.
Each testbench defines its own expected behavior. A matching replay alone
cannot establish that the design meets its specification.

After building, run `npm run smoke --prefix flow-hdl` to repeat the desktop check.
Append `-- --rtl` to include the optional Icarus replay. On headless Linux use
`xvfb-run -a` before the npm command. These checks use a source checkout and local
Python environment. Installer and bundled runtime qualification are separate.

The website job checks the block catalog and exercises the site in headless Chrome
at six screen widths. Set `FLOW_CHROME` to the Chrome executable and run
`node scripts/site-smoke.mjs` to repeat it locally.

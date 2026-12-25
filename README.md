# FlowHDL

[Website](https://flowhdl.org/) · [Get started](#getting-started) · [Block library](https://flowhdl.org/library.html) · [Examples](EXAMPLES.md)

Flow is an open-source alternative to MATLAB®, Simulink®, HDL Coder™, and HDL Verifier™
for the design and verification of signal processing algorithms targeting FPGAs and ASICs.

Flow translates model-based designs into synthesizable Verilog you can verify with Python testbenches.

![Frequency translator with a recorded clock selected in the waveform below the graph](site/media/light/waveforms.png)

## Why Flow?

Flow brings model-based design to HDL development without the cost of a MATLAB® or Simulink® license. It’s built to keep human engineers in the loop on complex designs while making it incredibly easy to tap into the power of agentic workflows.

Everything in Flow is plain text (flowgraphs are just JSON files), so agents can modify all of it, from graphs to testbenches to the analysis of verification artifacts.

The goal of Flow is to let a human track the design, understand it, and hold an architectural picture of how it all works while development moves at the speed of AI, all while making it feel natural and easy to jump into any level of the hierarchy and debug clock for clock without complex setup. Flow does this with a live graph that fully represents the HDL and shows how values move through it, clock by clock.

## How Flow works

When another editor or an agent changes the open `.flow` file, Flow pauses autosave. Choose **Reload graph** to load those changes without restarting the terminal. **Keep mine** replaces the file on disk with your open project after confirmation.

A `.flow` file stores the complete block diagram of your digital hardware, down to each block’s settings and the connections between ports. Flow translates that diagram into an [Amaranth](https://amaranth-lang.org/) module, then uses the same module to simulate the circuit and generate synthesizable Verilog.

[See the block diagram](https://flowhdl.org/#how-it-works) · [Explore co-simulation](https://flowhdl.org/#verify)

## Getting started

Download the [latest FlowHDL release](https://github.com/spetca/flowHDL/releases/latest) for macOS, Windows or Linux. Python and cocotb are included. You only need Node.js to build from source.

These builds have no verified publisher signature. You can use [SHA256SUMS](https://github.com/spetca/flowHDL/releases/latest/download/SHA256SUMS) to check your installer. RTL co-simulation requires a separate simulator. The optional Surfer waveform viewer is omitted from this release.

### Install FlowHDL on Linux

On Ubuntu 24.04, download the amd64 `.deb` file from [GitHub Releases](https://github.com/spetca/flowHDL/releases/latest). From the download directory, run the following command. Substitute the version you downloaded.

```sh
sudo apt install ./FlowHDL-0.9.2-linux-amd64.deb
```

Open FlowHDL from the applications menu or run `flowhdl` as your usual user.

The x86-64 AppImage requires FUSE and access to unprivileged user namespaces. If it reports a SUID sandbox error on Ubuntu, use the Debian package. Leave Chromium’s sandbox enabled.

### Open FlowHDL on macOS

1. In **About This Mac**, choose the Apple silicon download for an Apple chip or the Intel download for an Intel processor. Save the DMG in Downloads. Run this in Terminal to fetch the checksums from GitHub and verify the DMG.

   ```sh
   cd ~/Downloads &&
   curl -fsSL https://github.com/spetca/flowHDL/releases/latest/download/SHA256SUMS |
     grep 'mac-.*[.]dmg$' |
     shasum -a 256 --ignore-missing -c -
   ```

   Check that your DMG says `OK`. Stop if it fails.
2. Open the DMG, drag FlowHDL into Applications and eject the disk image. Launch it from Applications or run `open /Applications/FlowHDL.app`.
3. This build is not notarized by Apple. If Apple says it cannot verify FlowHDL, dismiss the alert. If you trust the download, go to **System Settings → Privacy & Security**, click **Open Anyway** next to FlowHDL and confirm. [Apple’s guide](https://support.apple.com/en-us/102445) explains the warning. Stop if macOS reports malware or a damaged app.

### Build from source

1. Install [Node.js](https://nodejs.org/en/download) 24 or newer.
2. Clone this repository or [download the ZIP](https://github.com/spetca/flowHDL/archive/refs/heads/main.zip) and extract it.
3. Open a terminal in the folder containing this README and run `npm start`.

The first launch builds the desktop app. Later launches reuse that build until the editor changes. For live editing with DevTools, run `npm run dev --prefix flow-hdl` after setup.

## Flow Quick Start

Let’s build a frequency translator block in Flow.

Open **Examples → frequency_translator** and choose **Save copy**.

In the image below, we’ve placed a numerically controlled oscillator (NCO) on the flowgraph. Two input ports, `tuning` and `phase_offset`, control the NCO. A complex multiplier combines the signal at input `x` with the NCO output and sends the product to output port `y`.

![Frequency translator flowgraph](site/media/light/graph.png)

[Follow the interactive walkthrough](https://flowhdl.org/#editor) · [Browse all examples](EXAMPLES.md)

## Custom modules

In **Modules**, choose **Add folder**. Flow remembers the folders you select and lists their designs under **Custom**. Use **Refresh** after adding or renaming files. To bring in a single `.flow` or Flow JSON file, choose **Import file**.

Drag a module onto the graph to save a snapshot with your design. Later edits to the source leave that instance unchanged. Open the source project from the arrow beside its test count to run its testbenches separately.

## Simulation and co-simulation

Flow turns your flowgraph into an [Amaranth](https://amaranth-lang.org/) simulation model and generates synthesizable Verilog from it.

Flow uses a single synchronous clock domain. Clock enables let different parts of your design process samples at different rates.

When you [run co-simulation](https://flowhdl.org/#editor), Flow uses [cocotb](https://www.cocotb.org/) to replay the same inputs and resets against the Verilog and compare outputs with the model clock by clock.

## Parallel tests

**Run all** in Results starts your tests side by side, and so does **Run all with co-simulation**. Each test, sweep case and RTL check is a separate process. A failure does not stop the others. **Stop** ends them all, including their simulators, and keeps the results that have finished. Anything a test starts ends with that test.

By default, Flow leaves two cores free and uses up to half of the installed memory. Change this in **Settings → Parallel tests**, or choose **Workers** in Results until you close Flow. Tests have no time limit unless you set one there. These limits belong to your computer and are not saved in projects.

### Sweeps

Call `sweep()` in a test to run it once for every combination of some values:

```python
# flow:script-v1
import numpy as np

p = sweep(shift_hz=[-62_500, 0, 62_500], initial_phase_deg=range(0, 360, 45), seed=range(4))
rng = np.random.default_rng(p.seed)
```

This test has 96 cases. The rest of the script stays the same: `assert` decides whether a case passes, and values in `meta` become columns that you can sort, filter and plot. Put `sweep()` near the top, because Flow first runs the script up to that line to read the values. They must be the same on every run.

A sweep keeps the outcome of each case but not its signals. **Open** runs one case again and records its signals, waveform and plots. The [frequency translator](site/media/frequency_translator.flow) is a complete example. A sweep can have up to 100,000 cases.

## Compile without the editor

The compiler is a Python package that runs on its own, for scripts and continuous integration. It reads the `.flow` files that the editor saves. From this folder, with Python 3.11 or newer:

```sh
python -m pip install ./flow-build/flowbuild
flow-compiler validate filter.flow
flow-compiler build filter.flow -o rtl
flow-compiler simulate filter.flow --inputs samples.json
```

`samples.json` maps each input name to its samples, such as `{"x": [1, 2, 3]}`. The same steps are available from Python:

```python
from flow_compiler import compile_design, read_design

design = compile_design(read_design("filter.flow"))
```

`flow-compiler analyze filter.flow` lists the latency of every path and the blocks whose inputs arrive on different clocks.

## Pipeline alignment

Turn on **View → Alignment** to see where a block combines signals that took a different number of clocks to arrive. It is advice: it never changes the design or blocks an export.

| State | Meaning |
| --- | --- |
| Aligned | All inputs took the same number of clocks. |
| Offset | One input is later, by the amount shown at its wire. |
| Intentional | You accepted that offset, as in a moving sum. It returns to Offset if the difference changes. |
| Unknown | There is no fixed answer, for example inside a feedback loop or at a black box. |

Paths are followed one by one, so a subsystem can delay its inputs by different amounts. A delay with an enable counts enabled samples, not clocks.

## Subsystem parameters

A subsystem can have parameters, such as `GAIN` or `DEPTH`. Open it, choose **Subsystem parameters** in the Design toolbar, and add a name. In any block inside, set **Value from** to that name. Each instance of the subsystem then has its own value: select the instance to see and change it. Ports and types follow the value, as if you had typed it into the block.

A name reaches the blocks directly inside the subsystem. A subsystem further inside takes the value as a parameter of its own: select that subsystem and use **Value from** there. A design has parameters too: they become subsystem parameters when another design adds it as a module, and you can set them without breaking the library link. A parameter holds one number, text or on/off value. Port widths are not parameters: they follow the wires, and a Quantize block still states its own output format.

In the file, a block's parameter names its source: `{"id": "gain", "parameter": "GAIN", "value": 3}`. The compiler replaces `value`.

Instances with the same hardware share one Verilog module. Selecting a line of a shared module offers the block in every instance.

## Assertions

An **Assertion** block states a condition that must hold on every clock. When it is false, the simulation stops and names the block and the clock, in the editor, in testbenches and with `flow-compiler simulate`. Connect the enable to skip clocks without valid data. The generated Verilog contains no logic for it.

## FPGA synthesis

Flow uses [Yosys](https://yosyshq.net/yosys/) or Vivado to synthesize your graph and report timing and utilization.

![Frequency translator and its FPGA synthesis report](site/media/light/synthesis-path.png)

<details>
<summary>Synthesis setup</summary>

On macOS or Linux, run `npm run setup:synthesis` and restart Flow. Open **Synthesis → Run Synthesis**.
ECP5 reference timing applies only to the ECP5.

For Vivado on Linux, select `bin/vivado` in **Settings → FPGA synthesis** and restart Flow.
Choose **Vivado · OOC** and enter the full part number. To run elsewhere, extract **Download Vivado run** and run `vivado -mode batch -source run.tcl` on a machine with Vivado.

</details>

<details>
<summary>Optional waveform viewer</summary>

The waveform viewer uses Surfer. Its compiled assets are excluded from Git.
For a local build, run `python3 scripts/install-surfer.py /path/to/viewer` before
starting or building the editor. The folder must contain the exact upstream
`surfer.js` and `surfer_bg.wasm` recorded in
[the viewer manifest](flow-hdl/public/vendor/surfer/PROVENANCE.json).
The original artifact link may have expired. Without these files you can still
export VCD recordings for an external viewer.

</details>

## License

MATLAB and Simulink are registered trademarks of The MathWorks, Inc.
HDL Coder and HDL Verifier are trademarks of The MathWorks, Inc.

FlowHDL's project-owned source is licensed under [MPL-2.0](LICENSE).
See [NOTICE](NOTICE) for the scope of this license and generated HDL.
Dependencies retain their own terms. Surfer is licensed under
[EUPL-1.2](flow-hdl/public/vendor/surfer/LICENSE-EUPL-1.2.txt).
The [supplemental notices](third_party/notices/manifest.json) identify their upstream sources.
Review the licenses and source availability of the components in any build before distributing it.

External code contributions are currently closed.

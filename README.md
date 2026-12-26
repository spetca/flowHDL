# FlowHDL

[Website](https://flowhdl.org/) · [Get started](#getting-started) · [Block library](https://flowhdl.org/library.html) · [Examples](EXAMPLES.md)

**Flow is a cross-platform [model-based engineering](https://en.wikipedia.org/wiki/Model-based_systems_engineering) suite for the design and verification of algorithms targeting FPGAs and ASICs.**

Generate synthesizable Verilog straight from your block diagram, with simulation and co-simulation built in.

An open source alternative to the MathWorks® Simulink® HDL workflow, including HDL Coder™ and HDL Verifier™.

![Frequency translator with a recorded clock selected in the waveform below the graph](site/media/light/waveforms.png)

## What can I do with it?

### Design

Build a circuit from the [block and module library](https://flowhdl.org/library.html). To reuse your own designs, choose **Modules → Add folder**. Flow lists them under **Custom**. With **Subsystem parameters**, two instances of the same filter can have different gains.

Flow saves each graph as plain JSON in a `.flow` file. If an AI agent edits the file, Flow pauses autosave. **Reload graph** shows the changes. **Keep mine** overwrites them after confirmation.

### Debug

Try a few inputs in **Vectors** without writing a testbench. Click **Step 1 clock** to watch the values on each wire. Select an earlier clock in **Waveform** to inspect the graph at that point.

### Verify

Write your testbenches in pure Python. In **Results**, choose **Run all** to test the model or **Run all with co-simulation** to check the generated Verilog against it.

Choose **Workers** in Results to set how many tests run in parallel. Set defaults for your machine in **Settings → Parallel tests**.

When an **Assertion** fails, Flow stops the simulation and reports the block and clock. Assertions add no logic to the generated Verilog.

## Flow Quick Start

Let’s build a frequency translator block in Flow. Open **Examples → frequency_translator** and choose **Save copy**.

In the image below, we’ve placed a numerically controlled oscillator (NCO) on the flowgraph. Two input ports, `tuning` and `phase_offset`, control the NCO. A complex multiplier combines the signal at input `x` with the NCO output and sends the product to output port `y`.

![Frequency translator flowgraph](site/media/light/graph.png)

Double-click `nco` to see how the oscillator is built. Back on the main graph, choose **View → Alignment**. The three-clock delay on `x` lines up its first sample with the oscillator’s first output.

In **Testbench**, open `translate`. The `inputs` dictionary maps each input port to its samples, one per clock. The test passes it to `sim.simulate()` and reads `run["y"]`.

Return to **Flowgraph**. Click **Show HDL** and select `mixer` to highlight its Verilog.

[Follow the interactive walkthrough](https://flowhdl.org/#editor) · [Browse all examples](EXAMPLES.md)

### Sweeps

Open `translate_sweep` to see how one [frequency translator test](site/media/frequency_translator.flow) covers 36 cases. In **Results**, open a case to rerun it and record its signals.

<details>
<summary>Set up a parameter sweep</summary>

Put `sweep()` near the top of the testbench. Flow reads the values before it starts the workers. They must be the same on every run.

```python
# flow:script-v1
import numpy as np

p = sweep(shift_hz=[-62_500, 0, 62_500], initial_phase_deg=range(0, 360, 45), seed=range(4))
rng = np.random.default_rng(p.seed)
```

This version runs 96 cases. Use `assert` to check each case. Values in `meta` appear as columns in Results. A sweep can have up to 100,000 cases.

</details>

## How Flow works

A `.flow` file stores the complete block diagram of your digital hardware. Flow translates that diagram into an [Amaranth](https://amaranth-lang.org/) module, then uses the same module to simulate the circuit and generate synthesizable Verilog.

Flow uses a single synchronous clock domain. Clock enables let different parts of your design process samples at different rates.

When you [run co-simulation](https://flowhdl.org/#editor), Flow uses [cocotb](https://www.cocotb.org/) to replay the same inputs and resets against the Verilog and compare outputs with the model clock by clock.

[See the block diagram](https://flowhdl.org/#how-it-works) · [Explore co-simulation](https://flowhdl.org/#verify)

<details>
<summary>Compile without the editor</summary>

From the repository root, use Python 3.11 or newer. Replace `filter.flow` with your project.

```sh
python -m pip install ./flow-build/flowbuild
flow-compiler validate filter.flow
flow-compiler build filter.flow -o rtl
flow-compiler simulate filter.flow --inputs samples.json
```

`samples.json` maps each input name to its samples, such as `{"x": [1, 2, 3]}`. You can also compile a project from Python.

```python
from flow_compiler import compile_design, read_design

design = compile_design(read_design("filter.flow"))
```

`flow-compiler analyze filter.flow` reports path delays and input offsets.

</details>

## FPGA synthesis

Flow uses [Yosys](https://yosyshq.net/yosys/) or Vivado to synthesize your graph and report timing and utilization.

<details>
<summary>Synthesis setup and example report</summary>

From the repository root on macOS or Linux, run `npm run setup:synthesis`. Restart Flow and choose **Synthesis → Run Synthesis**. ECP5 reference timing applies only to the ECP5.

For Vivado on Linux, select `bin/vivado` in **Settings → FPGA synthesis**. Restart Flow, choose **Vivado · OOC** and enter the full part number. To run elsewhere, extract **Download Vivado run** and run `vivado -mode batch -source run.tcl` on a machine with Vivado.

![Frequency translator and its FPGA synthesis report](site/media/light/synthesis-path.png)

</details>

## Why was Flow built?

**Flow started with a worry** about how AI can crank out a complex design faster than anyone can wrap their head around it.

Flow is an attempt to fix that. It's built for the pace of agentic workflows, but keeps engineers in full control. You work in a natural block diagram, from the top-level architecture down to a single wire on a single clock, instead of sifting through thousands of lines of agent-generated HDL slop.

## Getting started

[Download FlowHDL for macOS, Windows or Linux](https://github.com/spetca/flowHDL/releases/latest) · [SHA256 checksums](https://github.com/spetca/flowHDL/releases/latest/download/SHA256SUMS)

Python and cocotb are included. Install an RTL simulator separately for co-simulation. Only run Python tests you trust.

### Open FlowHDL on macOS

1. Choose the Apple silicon or Intel DMG for your Mac. Save it in Downloads. Verify the latest release in Terminal.

   ```sh
   cd ~/Downloads &&
   curl -fsSL https://github.com/spetca/flowHDL/releases/latest/download/SHA256SUMS |
     grep 'mac-.*[.]dmg$' |
     shasum -a 256 --ignore-missing -c -
   ```

   Check that your DMG says `OK`. Stop if it fails.
2. Open the DMG. Drag FlowHDL into Applications and eject the disk image. Launch it from Applications or run `open /Applications/FlowHDL.app`.
3. Apple hasn’t notarized this build. **Stop if macOS reports damage or malware.** If it can’t verify the developer and you trust the download, follow [Apple’s guide](https://support.apple.com/en-us/102445) to **System Settings → Privacy & Security → Open Anyway**.

### Install FlowHDL on Windows

Download the Windows x64 `.exe` from [GitHub Releases](https://github.com/spetca/flowHDL/releases/latest). Check its SHA-256 before you run the installer. This build has no verified publisher signature.

### Install FlowHDL on Linux

On Ubuntu 24.04 amd64, [set up the signed APT repository](scripts/apt/README.md#install-on-ubuntu-2404-amd64) for updates. For a single install, download the `.deb` and run this command from its directory. Use the version you downloaded.

```sh
sudo apt install ./FlowHDL-0.9.3-linux-amd64.deb
```

Run `flowhdl` as your usual user. The AppImage needs FUSE and unprivileged user namespaces. If Ubuntu reports a SUID sandbox error, use the Debian package.

<details>
<summary>Build from source</summary>

Install [Node.js](https://nodejs.org/en/download) 24 or newer. Clone the repository or extract the [source ZIP](https://github.com/spetca/flowHDL/archive/refs/heads/main.zip). Run `npm start` from the repository root. For live editing with DevTools, run `npm run dev --prefix flow-hdl` after setup.

</details>

<details>
<summary>Optional VCD viewer</summary>

The built-in Vectors waveform viewer works with every installer. To open VCD files inside Flow, build from source with Surfer.

Run `python3 scripts/install-surfer.py /path/to/viewer` before you build. The folder must contain the exact `surfer.js` and `surfer_bg.wasm` files in the [viewer manifest](flow-hdl/public/vendor/surfer/PROVENANCE.json). The original artifact link may have expired. You can also export VCD files to an external viewer.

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

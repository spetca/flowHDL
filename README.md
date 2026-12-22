# FlowHDL

[Website](https://flowhdl.org/) · [Get started](#getting-started) · [Block library](https://flowhdl.org/library.html) · [Examples](EXAMPLES.md)

Flow is an open-source alternative to MATLAB®, Simulink®, HDL Coder™, and HDL Verifier™
for the design and verification of signal processing algorithms targeting FPGAs and ASICs.

Flow translates model-based designs into synthesizable Verilog you can verify with Python testbenches.

![Flow showing live values on the wires of a frequency translator](site/media/vectors.png)

## Why Flow?

Flow brings model-based design to HDL development without the cost of a MATLAB® or Simulink® license. It’s built to keep human engineers in the loop on complex designs while making it incredibly easy to tap into the power of agentic workflows.

Everything in Flow is plain text (flowgraphs are just JSON files), so agents can modify all of it, from graphs to testbenches to the analysis of verification artifacts.

The goal of Flow is to let a human track the design, understand it, and hold an architectural picture of how it all works while development moves at the speed of AI, all while making it feel natural and easy to jump into any level of the hierarchy and debug clock for clock without complex setup. Flow does this with a live graph that fully represents the HDL and shows how values move through it, clock by clock.

## How Flow works

A `.flow` file stores the complete block diagram of your digital hardware, down to each block’s settings and the connections between ports. Flow translates that diagram into an [Amaranth](https://amaranth-lang.org/) module, then uses the same module to simulate the circuit and generate synthesizable Verilog.

[See the block diagram](https://flowhdl.org/#how-it-works) · [Explore co-simulation](https://flowhdl.org/#verify)

## Getting started

Download the [latest FlowHDL release](https://github.com/spetca/flowHDL/releases/latest) for macOS, Windows or Linux. Python and cocotb are included. You only need Node.js to build from source.

These builds have no verified publisher signature. You can use [SHA256SUMS](https://github.com/spetca/flowHDL/releases/latest/download/SHA256SUMS) to check your installer. RTL co-simulation requires a separate simulator. The optional Surfer waveform viewer is omitted from this release.

### Install FlowHDL on Linux

On Ubuntu 24.04, download the amd64 `.deb` file from [GitHub Releases](https://github.com/spetca/flowHDL/releases/latest). From the download directory, run the following command. Substitute the version you downloaded.

```sh
sudo apt install ./FlowHDL-0.4.0-linux-amd64.deb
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

[Copy the commands for macOS, Windows or Linux](https://flowhdl.org/#start)

Keep the terminal open. Flow sets up Python and cocotb on first launch.
You can skip the optional Icarus Verilog installation if you only need model
simulation. Flow asks before running Python tests from a project you opened. Only run testbenches you trust. They run with your account’s permissions.

Give each signal a unique wire name. Branches of the same wire share a name.
Flow flags names that conflict with generated code before simulation or export.

The FFT and complex LMS generators keep separate real and imaginary outputs by default.
Turn off `splitOutput` to route each pair as one complex wire.

## Flow Quick Start

Let’s build a frequency translator block in Flow.

Open **Examples → frequency_translator** and choose **Save copy**.

The numerically controlled oscillator (NCO) uses `tuning` for the frequency shift and `phase_offset` for the starting angle. The delay on `x` matches the three clocks through the NCO, so the multiplier pairs `x[0]` with the initial phase.

![Frequency translator flowgraph](site/media/graph.png)

[Follow the interactive walkthrough](https://flowhdl.org/#editor) · [Browse all examples](EXAMPLES.md)

## Simulation and co-simulation

Flow turns your flowgraph into an [Amaranth](https://amaranth-lang.org/) simulation model and generates synthesizable Verilog from it.

When you [run co-simulation](https://flowhdl.org/#editor), Flow uses [cocotb](https://www.cocotb.org/) to replay the same inputs and resets against the Verilog and compare outputs with the model clock by clock.

### Pipeline delay

The number below a linked module shows its data delay. For the FFT, count enabled clocks from the first sample to the first valid output. A stall pauses the count.

Double-click a linked module to preview how a pipeline change affects its delay. In an LMS filter, the added delay means each weight update uses an older gradient. If the filter stops converging in your testbench, try a smaller step by increasing `muShift`.

For example, the four-tap NLMS filter adds 49 enabled clocks to the feedback path when pipelined. To repeat its quiet-input test with the pipeline on, set `muShift` to 5 and run 600 samples. The original 100-sample test uses a larger step and assumes immediate feedback.

## FPGA synthesis

Flow uses [Yosys](https://yosyshq.net/yosys/) to estimate how much of the FPGA your design uses. The timing report names the device used to estimate the maximum clock frequency.

![Frequency translator and its FPGA synthesis report](site/media/synthesis-path.png)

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

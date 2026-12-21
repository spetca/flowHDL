# FlowHDL

[Website](https://flowhdl.org/) · [Get started](#getting-started) · [Block library](https://flowhdl.org/library.html) · [Examples](EXAMPLES.md)

Flow is an open-source alternative to MATLAB®, Simulink®, HDL Coder™, and HDL Verifier™
for the design and verification of signal processing algorithms targeting FPGAs and ASICs.

Flow translates model-based designs into synthesizable Verilog you can verify with Python testbenches.

![Flow showing live values on the wires of a frequency translator](site/media/vectors.png)

## Why Flow?

Flowgraphs are plain JSON and testbenches are Python, so AI agents can edit the
same design you see in the editor. Open a module to see the circuit inside it.
If a test fails, follow the recorded signals on the graph one clock at a time.

## How Flow works

Flow translates your block diagram into an [Amaranth](https://amaranth-lang.org/)
module for simulation and Verilog generation. During co-simulation,
[cocotb](https://www.cocotb.org/) replays the test inputs and resets against the
generated Verilog. Flow compares the outputs with the model on every clock.

[See the block diagram](https://flowhdl.org/#how-it-works) · [Explore co-simulation](https://flowhdl.org/#verify)

## Getting started

Download the [latest FlowHDL release](https://github.com/spetca/flowHDL/releases/latest) for macOS, Windows or Linux. Python and cocotb are included. You only need Node.js to build from source.

These builds have no verified publisher signature. You can use [SHA256SUMS](https://github.com/spetca/flowHDL/releases/latest/download/SHA256SUMS) to check your installer. RTL co-simulation requires a separate simulator. The optional Surfer waveform viewer is omitted from this release.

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
simulation. Only run testbenches you trust. They run with your account’s permissions.

## Flow Quick Start

Open **Examples → frequency_translator** and choose **Save copy**.
In **Testbench**, run `translate` to see how the oscillator shifts the input tone.
To check the generated Verilog, choose **Run all with co-simulation** in **Results**.

Double-click empty space on the graph to add a block. In the source build, click the pencil beside the current module name above the graph to rename it. Linked library modules are read-only.

[Follow the interactive walkthrough](https://flowhdl.org/#editor) · [Browse all examples](EXAMPLES.md)

## FPGA synthesis

Flow uses Yosys to estimate FPGA resource usage and shows timing estimates alongside your flowgraph.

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

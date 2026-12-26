# FlowHDL

[Website](https://flowhdl.org/)

**Flow is a cross-platform [model-based engineering](https://en.wikipedia.org/wiki/Model-based_systems_engineering) suite for the design and verification of algorithms targeting FPGAs and ASICs.** An open source alternative to the MathWorks® Simulink® HDL workflow, including HDL Coder™ and HDL Verifier™.

![Frequency translator with a recorded clock selected in the waveform below the graph](site/media/light/waveforms.png)

## Flow Quick Start

The best way to learn Flow is to [follow the interactive walkthrough](https://flowhdl.org/#editor) or [browse all example](EXAMPLES.md) flowgraphs and testbenches.

## How Flow works

[See how Flow works](https://flowhdl.org/#how-it-works)

[Explore simulation and co-simulation in Flow](https://flowhdl.org/#verify)

## Install FlowHDL

[Download FlowHDL for macOS, Windows or Linux](https://github.com/spetca/flowHDL/releases/latest) · [SHA256 checksums](https://github.com/spetca/flowHDL/releases/latest/download/SHA256SUMS)

Python and cocotb are included. Install an RTL simulator separately for co-simulation. Only run Python tests you trust.

<a name="open-flowhdl-on-macos"></a>

### macOS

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

### Windows

Download the Windows x64 `.exe` from [GitHub Releases](https://github.com/spetca/flowHDL/releases/latest). Check its SHA-256 before you run the installer. This build has no verified publisher signature.

<a name="install-flowhdl-on-linux"></a>

### Linux

On Ubuntu 24.04 amd64, [set up the signed APT repository](scripts/apt/README.md#install-on-ubuntu-2404-amd64) for updates. For a single install, download the `.deb` and run this command from its directory. Use the version you downloaded.

```sh
sudo apt install ./FlowHDL-0.10.1-linux-amd64.deb
```

Run `flowhdl` as your usual user. The AppImage needs FUSE and unprivileged user namespaces. If Ubuntu reports a SUID sandbox error, use the Debian package.

<details>
<summary>Build from source</summary>

Install [Node.js](https://nodejs.org/en/download) 24 or newer. Clone the repository or extract the [source ZIP](https://github.com/spetca/flowHDL/archive/refs/heads/main.zip). Run `npm start` from the repository root. For live editing with DevTools, run `npm run dev --prefix flow-hdl` after setup.

</details>

## FlowHDL CLI

Flow is built for agentic workflows and comes with a full command-line interface for headless design and verification.

[Read the full CLI guide](FLOW_CLI.md)

## Mini docs

### Simulation and verification

<details>
<summary>Run the translate testbench</summary>

1. Open **Home → Examples → frequency_translator**.
2. Choose **Testbench → Scripts → translate.py** to open the `translate` testbench.
3. Click **Run** in the upper right. The test checks that the circuit shifts a 125 kHz tone down to 62.5 kHz.
4. Open **Results → Summary**. Look for **Pass** in the **Model** column of the `translate` row.

If an **Assertion** block fails, Flow stops the simulation and reports the block and clock. Assertions add no logic to the generated Verilog.

![The translate.py testbench selected in Scripts, with Run at the upper right](.github/images/translate-testbench.png)

</details>

<details>
<summary>Check the generated Verilog against the model</summary>

1. Open **Home → Examples → frequency_translator**.
2. Go to **Results → Summary**. Select an installed RTL simulator, such as **Icarus Verilog**.
3. Click **Run all with co-simulation**. Flow replays each testbench’s inputs and resets against the generated Verilog.
4. Check the **RTL co-simulation** column. **Matched · Current** means the outputs agreed on every clock for the current design and test.
5. Expand **Simulator output** to read the log.

![Icarus Verilog matches all four frequency translator tests, including 36 sweep cases](.github/images/rtl-results.png)

</details>

<details>
<summary>Follow a sample through the graph</summary>

1. Open **Home → Examples → frequency_translator**.
2. Choose **Vectors → Units → Raw integers**.
3. Enter `16384, 0, 0, 0, 0` for `x`. Set both `tuning` and `phase_offset` to `0`.
4. Click **Run vector**. The waveform opens below the graph.
5. Select clock **1** to see the input sample on `x`. Select clock **4** to see it reach the mixer.
6. Use the arrows beside **Clock** to step backward or forward through the recording.

Vectors shows values **before** each rising edge. The input delay holds the sample for three clocks. The mixer sees it after edge 3, before edge 4.

![Clock 4 selected in the waveform with the delayed sample at the mixer and the product on y](.github/images/vector-replay.png)

</details>

<details>
<summary>Open a testbench waveform in Surfer</summary>

These steps require a build with Surfer. The **Vectors** waveform above works with every installer.

1. Open **Home → Examples → frequency_translator**.
2. Choose **Results → Summary → Run all**.
3. Expand the `phase_sweep` testbench row. Click **Waveform · run-1.vcd**.
4. Compare `lo_re` and `lo_im` as the oscillator phase changes.

![The phase_sweep testbench recording in Surfer with the oscillator and mixer signals](.github/images/phase-vcd.png)

</details>

<details>
<summary>Build Flow with the optional Surfer viewer</summary>

1. Get the versions of `surfer.js` and `surfer_bg.wasm` listed in the [viewer manifest](flow-hdl/public/vendor/surfer/PROVENANCE.json). The original artifact link may have expired.
2. Put both files in one folder. Replace `/path/to/viewer` below with that folder’s path.
3. From the repository root, install the viewer and start Flow.

   ```sh
   python3 scripts/install-surfer.py /path/to/viewer
   npm start
   ```

</details>

### Sweeps

<details>
<summary>Run a parameter sweep and inspect one case</summary>

1. Open **Home → Examples → frequency_translator**.
2. Choose **Testbench → Scripts → translate_sweep.py**.
3. Click **Run**. Flow runs the `translate_sweep` testbench once for each combination of parameter values.
4. Open **Results → Summary**. Expand `translate_sweep` to see all 36 cases.
5. Click **Open** in the **Signals** column to rerun one case and record its signals.

![The expanded translate_sweep results with an Open button for each case](.github/images/sweep-cases.png)

</details>

<details>
<summary>Change the sweep from 36 to 72 cases</summary>

1. Open **Home → Examples → frequency_translator**. Click **Save copy** to edit the example.
2. Choose **Testbench → Scripts → translate_sweep.py**. Find the `sweep()` call near the top.

   ```python
   p = sweep(
       shift_hz=[-62_500, 0, 62_500],
       initial_phase_deg=[0, 45, 90, 180, -45, 360],
       seed=range(2),
   )
   ```

3. Change `seed=range(2)` to `seed=range(4)`. Each frequency and phase combination now uses four noise patterns.
4. Click **Run**. Open **Results → Summary → translate_sweep** to check that all 72 cases ran.

In your own testbench, call `sweep()` once. Read the current case’s values from `p`, such as `p.shift_hz`. Add measurements to `meta` to show them as columns in **Results**.

</details>

<details>
<summary>Run tests and sweep cases in parallel</summary>

1. Open **Home → Examples → frequency_translator**.
2. Choose **Results → Summary → Workers → 4** to run up to four cases at once. Select **Auto** to let Flow choose.
3. Click **Run all**. The line above the table shows how many workers are busy and how many cases are queued.
4. To keep a limit across sessions, choose **Settings → Parallel tests → Workers**. Click **Save test limits**.

![The frequency translator suite with four workers in use and more cases queued](.github/images/parallel-tests.png)

</details>

### FPGA synthesis

<details>
<summary>Estimate FPGA resource use with Yosys</summary>

1. Select your [Yosys](https://yosyshq.net/yosys/) executable in **Settings → FPGA synthesis**. If you need Yosys on macOS or Linux, run `npm run setup:synthesis` from the repository root.
2. Restart Flow. Open **Home → Examples → frequency_translator**.
3. Choose **Synthesis → Target → Yosys · 7-series**. Select your FPGA under **Part**.
4. Click **Run Synthesis**. Read the **Resources** table for the selected part.

If you select **ECP5 timing**, the clock estimate applies only to the ECP5 reference device.

![The frequency translator beside its Yosys resource report and separate ECP5 timing estimate](site/media/light/synthesis-path.png)

</details>

<details>
<summary>Run Vivado from Flow on Linux</summary>

1. Choose **Settings → FPGA synthesis**. Select the `bin/vivado` executable in your Vivado installation.
2. Restart Flow and open your design.
3. Choose **Synthesis → Target → Vivado · OOC**.
4. Enter the full FPGA part number in **Part** and the target frequency in **Clock**.
5. Click **Run Synthesis**. Flow generates `run.tcl` and runs Vivado for you.

</details>

<details>
<summary>Run Vivado on another machine</summary>

1. Open your design in Flow. Choose **Synthesis → Target → Vivado · OOC**.
2. Enter the full FPGA part number and the target clock frequency in MHz.
3. Click **Download Vivado run**. The ZIP includes the Verilog and `run.tcl`. Flow generates this script with your part number and clock constraint.
4. Copy the ZIP to the machine with Vivado. Extract it and open a terminal in the folder that contains `run.tcl`.
5. Run the script that Flow generated.

   ```sh
   vivado -mode batch -source run.tcl
   ```

6. Open `timing.rpt` for setup and hold timing. Open `utilization.rpt` for resource use.

</details>

### Command line

<details>
<summary>Get the flow command</summary>

- **In Flow:** open the terminal. `flow` is ready to use.
- **On Ubuntu or Debian:** the `.deb` package installs `flow` for every terminal.
- **On a Mac:** link the command from the app. Your PATH must include `/usr/local/bin`.

   ```sh
   sudo mkdir -p /usr/local/bin
   sudo ln -s /Applications/FlowHDL.app/Contents/Resources/runtime/bin/flow /usr/local/bin/flow
   ```

- **On Windows:** add the `resources\runtime\bin` folder of your FlowHDL installation to PATH.
- **From this repository:** run `npm run setup`, then use `flow-build/bin/flow`. To install the command without the app, activate a virtual environment with Python 3.11 or later and run `python -m pip install ./flow-build/flowbuild`.

</details>

<details>
<summary>Test the frequency translator and compare it with its Verilog</summary>

1. Install [Icarus Verilog](https://steveicarus.github.io/iverilog/).
2. From the repository root, run the tests that the design holds. Expect 36 of 36 cases to pass.

   ```sh
   flow test site/media/frequency_translator.flow --rtl icarus
   ```

3. Run one case in full. Add `--json` for output that a program can read.

   ```sh
   flow test site/media/frequency_translator.flow --case 3 --json
   ```

A test runs the Python stored in the design. Run only designs that you trust.

</details>

<details>
<summary>Build a small design in the terminal</summary>

1. Create a design with an input, a gain and an output.

   ```sh
   flow new scaler.flow
   flow add scaler.flow inPort x --type s16.15
   flow add scaler.flow gain scale gain=3
   flow add scaler.flow outPort y
   ```

2. Connect the blocks. Flow works out the types and refuses a wire that does not fit. A gain keeps the width of its input, so give it two more bits for the factor 3.

   ```sh
   flow connect scaler.flow x scale
   flow set scaler.flow scale --type s18.15
   flow connect scaler.flow scale y
   ```

3. Look at the result with `flow show scaler.flow`, or open it in Flow.

Run `flow blocks` to list the blocks, and `flow blocks gain` for the ports and parameters of one.

</details>

<details>
<summary>Generate Verilog and synthesize it</summary>

1. From the repository root, check the delay from `x` to `y` in the [frequency translator](site/media/frequency_translator.flow). Expect three clocks.

   ```sh
   flow analyze site/media/frequency_translator.flow
   ```

2. Generate Verilog in the `rtl/` folder. Open `rtl/frequency_translator.v` to see the top-level module.

   ```sh
   flow build site/media/frequency_translator.flow -o rtl
   ```

3. List the FPGA targets that your computer can run. Then synthesize for one of them.

   ```sh
   flow synth --targets
   flow synth site/media/frequency_translator.flow --target ecp5 --clock 80
   ```

</details>

<details>
<summary>Simulate the frequency translator from a JSON file</summary>

1. Make sure that `flow --version` works in your terminal.
2. Save these raw samples as `inputs.json` in the repository root. Each list supplies one value per clock.

   ```json
   {"x": [16384, 0, 0, 0, 0], "tuning": [0, 0, 0, 0, 0], "phase_offset": [0, 0, 0, 0, 0]}
   ```

3. Run the simulation from the repository root.

   ```sh
   flow simulate site/media/frequency_translator.flow --inputs inputs.json -o samples.json
   ```

4. Open `samples.json`. Under `signals`, find `y_re`. The third sample is the first nonzero value.

The compiler records **after** each rising edge. Its third sample matches the value shown **before** edge 4 in Vectors.

</details>

<details>
<summary>Compile a design from Python</summary>

1. Activate the virtual environment where you installed the `flow` command.
2. From the repository root, start Python with `python`.
3. Run this code to compile the frequency translator and list the generated files.

   ```python
   from flow_compiler import compile_design, read_design

   design = compile_design(read_design("site/media/frequency_translator.flow"))
   for file in design.files:
       print(file["filename"])
   ```

4. Use `file["content"]` inside the loop to read each file’s contents.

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

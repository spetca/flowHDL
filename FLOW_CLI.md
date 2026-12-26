# Working with Flow designs

This guide is for coding agents, and for anyone who works without the editor. A `.flow` file is a hardware design: blocks, wires between them, and Python tests. The `flow` command reads, changes, tests and synthesizes it. Everything runs on one clock.

**Change designs with `flow add`, `connect`, `set`, `disconnect` and `remove`, not by editing the JSON.** They create the ids, ports and wires, carry signal types along the wires, and refuse a change that would make wrong hardware. Open the JSON only for what no command covers, then run `flow validate`.

## Start the command

- In the terminal of the Flow app, `flow` is ready to use.
- In a clone of the repository, run `npm run setup` once, then `flow-build/bin/flow`.
- With Python 3.11 or later, `python -m pip install ./flow-build/flowbuild` installs `flow` from a clone.

`flow --help` lists the commands and `flow COMMAND --help` explains one. Add `--json` for output that a program reads. Every command exits with 0 for success, 1 if the design or a test is wrong, and 2 if the command could not run.

## The loop

```sh
flow show design.flow                      # blocks, wires, tests, open inputs
flow blocks gain                           # ports, parameters and latency of one kind of block
flow add design.flow gain scale gain=4     # change something
flow connect design.flow mixer scale
flow test design.flow --rtl icarus --json  # run the tests, also against the Verilog
```

Work until `flow test` exits with 0 and `flow show` lists no open inputs. A design with open inputs is unfinished, so `flow test` and `flow build` refuse it.

## Read a design

```sh
flow show design.flow                 # the top level
flow show design.flow nco             # inside a subsystem, or the ports of one block
flow show design.flow --all           # every level
flow show design.flow --test NAME     # the script of a test
flow blocks                           # every kind of block
flow analyze design.flow              # latency of each path, and inputs that arrive on different clocks
```

Names work as paths. `nco/phase` is the block `phase` in the subsystem `nco`, and `mixer.din_1` is one port of `mixer`. Leave out the port if the block has only one on that side. If a name can mean two things, the command is refused and shows how to choose with an ID, such as `@late` or `@sum.din_0`.

Types are written as `s16` (signed, 16 bits), `u8`, `s16.15` (16 bits in total, 15 of them fraction), `cs16.15` (complex) and `cs16.15x4` (four samples on each clock). The app labels `s16.15` as `sQ0.15`.

## Change a design

This builds a complete design from nothing.

```sh
flow new scaler.flow
flow add scaler.flow inPort x --type s16.15
flow add scaler.flow gain scale gain=3
flow add scaler.flow delay hold delay=2
flow add scaler.flow outPort y
flow connect scaler.flow x scale
flow set scaler.flow scale --type s18.15   # a gain keeps the width of its input
flow connect scaler.flow scale hold
flow connect scaler.flow hold y
flow validate scaler.flow
```

- `flow set design.flow scale gain=5` changes a parameter, `--type s19.15` the output type and `--name first` the name. `flow set design.flow . N=8` changes a parameter of the design itself.
- An input takes one wire. To move a wire, disconnect it first.
- To put a block in a wire, disconnect the wire, add the block, and connect both sides.
- Types follow the wires. `adder`, `subtractor`, `multiplier` and `negate` grow, so their results always fit. `gain`, `accumulator` and `fir` keep a width that you choose, and values that do not fit wrap around. Give them enough bits with `--type` after you connect their input. Use a `quantize` block to come back to a narrower type. A feedback loop through an adder always needs one.
- Every loop needs a `delay` or another block that stores a value.
- `inPort` and `outPort` blocks inside a subsystem are its ports outside.
- A subsystem that is linked to a library module cannot change. Its owner can make it an editable copy in the app.
- Each command saves the file. If the design is open in the app, the app offers to reload it.

These commands add single blocks. Library modules such as an NCO or an FIR filter, and new subsystems, are made in the app.

## Test a design

A test is a Python script. The first line must be `# flow:script-v1`. `sim`, `sweep`, `meta` and `plot` are there without an import, and NumPy and SciPy are installed.

```python
# flow:script-v1
import numpy as np

p = sweep(level=[0.25, 0.5], seed=range(4))      # optional: one case for each combination

count = 64
x = np.random.default_rng(p.seed).uniform(-p.level, p.level, count)
raw = np.rint(x * 2**15).astype(int)
run = sim.simulate({"x": np.pad(raw, (0, 1))}, units="raw")

# simulate records after each clock edge, so a latency of 2 clocks puts sample n at index n + 1.
y = np.array(run["y"].raw_real)[1:]
assert np.array_equal(y, 3 * raw)
meta["peak"] = int(abs(y).max())                 # numbers here are reported for each case
```

- `sim.simulate(inputs, units="raw")` takes integers, one for each clock and input. With `units="signal"` it takes real values. `run["y"]` has `raw_real`, `raw_imag`, `real` and `imag`.
- A failed `assert`, or an `assertion` block in the design, fails the test.
- Compute the expected output on your own, from the specification. Copying the design's output into the test proves nothing.

```sh
flow test design.flow                                   # every test in the design
flow test design.flow translate --rtl icarus            # one test, also compared with the Verilog
flow test design.flow translate --case seed=1,level=0.5 # one case of a sweep in full
flow test design.flow --script check.py                 # a script that the design does not hold yet
flow test design.flow --script check.py --save check    # keep it in the design once it ran
flow test design.flow -o results                        # save signals, waveforms and plots
```

For a sweep, the report has the number of cases, the range of each number in `meta`, and up to 20 cases that failed. Add `--rows` for every case. `--rtl` runs the same samples through the exported Verilog in Icarus, Verilator or Questa and compares every output on every clock. `--save` refuses to replace a test that someone changed in the design while yours ran, and the command fails. With `-o`, a new run replaces the last one only if nobody changed its files and it did not start later. Otherwise it goes into a new folder beside it, such as `check_2`. A failed Verilog comparison is part of the saved result. Tests run the Python stored in the design, so run only designs that you trust.

## Generate Verilog and synthesize

```sh
flow build design.flow -o rtl
flow synth --targets                                    # what this computer can run
flow synth design.flow --target ecp5 --clock 100 --json
flow synth design.flow --target vivado --part xc7a200tfbg484-1 --kit run.zip  # for a computer with Vivado
```

`flow synth` exits with 0 when synthesis finishes, also if the design misses the clock. Check `timingMet`. It is `null` if the target gives no timing. For a design that is too slow, start at the longest path in the report and add `delay` blocks there, then use `flow analyze` to find inputs that no longer line up.

## Work on Flow itself

- `flow-hdl` is the editor, `flow-build/flowbuild/flow_compiler` the compiler, `flow_runtime` the test queue, RTL replay and synthesis, `flow_cli` this command, and `app` the local server of the editor.
- `.gitignore` lists the files that belong to the repository. Add every new file there.
- The type rules in `flow_cli/editing/propagation.py` repeat those of the editor. Change both, then run `scripts/test_cli_editing.py`.
- After a change to a block or its help text, run `node scripts/block-library.mjs`.
- `.github/workflows/check.yml` lists every check.

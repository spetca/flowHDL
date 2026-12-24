import { Adder } from "../containers/Adder.ts";
import { Subtractor } from "../containers/Subtractor.ts";
import { Multiplier } from "../containers/Multiplier.ts";
import { Gain } from "../containers/Gain.ts";
import { Negate } from "../containers/Negate.ts";
import { Abs } from "../containers/Abs.ts";
import { Quantize } from "../containers/Quantize.ts";
import { BitShiftLeft } from "../containers/BitShiftLeft.ts";
import { BitShiftRight } from "../containers/BitShiftRight.ts";
import { BitConcat } from "../containers/BitConcat.ts";
import { BitSlice } from "../containers/BitSlice.ts";
import { BitRotate } from "../containers/BitRotate.ts";
import { LogicalAnd } from "../containers/LogicalAnd.ts";
import { LogicalOr } from "../containers/LogicalOr.ts";
import { LogicalXor } from "../containers/LogicalXor.ts";
import { Compare } from "../containers/Compare.ts";
import { LogicalNot } from "../containers/LogicalNot.ts";
import { Constant } from "../containers/Constant.ts";
import { Ground } from "../containers/Ground.ts";
import { Assertion } from "../containers/Assertion.ts";
import { Terminate } from "../containers/Terminate.ts";
import { Mux2 } from "../containers/Mux2.ts";
import { MuxN } from "../containers/MuxN.ts";
import { Demux2 } from "../containers/Demux2.ts";
import { MultiportSwitch } from "../containers/MultiportSwitch.ts";
import { Delay } from "../containers/Delay.ts";
import { Accumulator } from "../containers/Accumulator.ts";
import { FIR } from "../containers/FIR.ts";
import { Blackbox } from "../containers/Blackbox.ts";
import { InPort } from "../containers/InPort.ts";
import { OutPort } from "../containers/OutPort.ts";
import { FFT } from "../containers/FFT.ts";
import { CORDIC } from "../containers/CORDIC.ts";
import { NCO } from "../containers/NCO.ts";
import {ROM} from "../containers/ROM.ts";
import {RAM} from "../containers/RAM.ts";
import {SimpleDualRAM} from "../containers/SimpleDualRAM.ts";
import {DualRAM} from "../containers/DualRAM.ts";
import {TrueDualRAM} from "../containers/TrueDualRAM.ts";
import {RealImagToComplex, ComplexToRealImag, LanePack, LaneUnpack} from "../containers/SignalRouting.ts";
import type {Block} from '../containers/Block.ts';

// The palette, reference generator and regression suite use these same factories.
const constructors: readonly (new () => Block)[] = [
    // Ports
    InPort,
    OutPort,

    // Arithmetic
    Adder,
    Subtractor,
    Multiplier,
    Gain,
    Negate,
    Abs,
    Quantize,

    // Bit operations
    BitShiftLeft,
    BitShiftRight,
    BitConcat,
    BitSlice,
    BitRotate,

    // Logic
    LogicalAnd,
    LogicalOr,
    LogicalXor,
    Compare,
    LogicalNot,

    // Routing
    RealImagToComplex,
    ComplexToRealImag,
    LanePack,
    LaneUnpack,
    Mux2,
    MuxN,
    Demux2,
    MultiportSwitch,

    // Sources / Sinks
    Constant,
    ROM,
    RAM,
    SimpleDualRAM,
    DualRAM,
    TrueDualRAM,
    Ground,
    Terminate,
    Assertion,

    // Sequential
    Delay,
    Accumulator,
    FIR,

    // DSP
    FFT,
    CORDIC,
    NCO,

    // Custom
    Blackbox,
];

const catalog = new Map<string, new () => Block>();
for (const Constructor of constructors) {
    const id = new Constructor().id;
    if (catalog.has(id)) throw Error('Duplicate primitive ' + id);
    catalog.set(id, Constructor);
}
export const primitiveCatalog: ReadonlyMap<string, new () => Block> = catalog;

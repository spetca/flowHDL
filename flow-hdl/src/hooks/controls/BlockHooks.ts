import { useEffect, useState } from "react";
import { TLibraryDescriptor } from "../../types/TLibraryProps.ts";
import { Adder } from "../../containers/Adder.ts";
import { Subtractor } from "../../containers/Subtractor.ts";
import { Multiplier } from "../../containers/Multiplier.ts";
import { Gain } from "../../containers/Gain.ts";
import { Negate } from "../../containers/Negate.ts";
import { Abs } from "../../containers/Abs.ts";
import { Quantize } from "../../containers/Quantize.ts";
import { BitShiftLeft } from "../../containers/BitShiftLeft.ts";
import { BitShiftRight } from "../../containers/BitShiftRight.ts";
import { BitConcat } from "../../containers/BitConcat.ts";
import { BitSlice } from "../../containers/BitSlice.ts";
import { BitRotate } from "../../containers/BitRotate.ts";
import { LogicalAnd } from "../../containers/LogicalAnd.ts";
import { LogicalOr } from "../../containers/LogicalOr.ts";
import { LogicalXor } from "../../containers/LogicalXor.ts";
import { Compare } from "../../containers/Compare.ts";
import { LogicalNot } from "../../containers/LogicalNot.ts";
import { Constant } from "../../containers/Constant.ts";
import { Ground } from "../../containers/Ground.ts";
import { Terminate } from "../../containers/Terminate.ts";
import { Mux2 } from "../../containers/Mux2.ts";
import { MuxN } from "../../containers/MuxN.ts";
import { Demux2 } from "../../containers/Demux2.ts";
import { MultiportSwitch } from "../../containers/MultiportSwitch.ts";
import { Delay } from "../../containers/Delay.ts";
import { Accumulator } from "../../containers/Accumulator.ts";
import { FIR } from "../../containers/FIR.ts";
import { Blackbox } from "../../containers/Blackbox.ts";
import { InPort } from "../../containers/InPort.ts";
import { OutPort } from "../../containers/OutPort.ts";
import { FFT } from "../../containers/FFT.ts";
import { CORDIC } from "../../containers/CORDIC.ts";
import { NCO } from "../../containers/NCO.ts";
import registry from "../../lib/Registry.ts";
import {libraryDescriptions,isDiscoverableBlock} from '../../lib/LibraryOrganization.ts';
import {ROM} from "../../containers/ROM.ts";
import {RAM} from "../../containers/RAM.ts";
import {SimpleDualRAM} from "../../containers/SimpleDualRAM.ts";
import {DualRAM} from "../../containers/DualRAM.ts";
import {TrueDualRAM} from "../../containers/TrueDualRAM.ts";
import {RealImagToComplex, ComplexToRealImag, LanePack, LaneUnpack} from "../../containers/SignalRouting.ts";

export const blockHooks = () => {
    const [blockDescriptors, setBlocks] = useState<TLibraryDescriptor[]>([]);

    const addBlock = (blockClass: any, isCore: boolean) => {
        const block = new blockClass();

        if (registry.add(block.id, () => new blockClass()) && isDiscoverableBlock(block.id)) {
            setBlocks((descriptors: TLibraryDescriptor[]) => [
                ...descriptors,
                {
                    id: block.id,
                    name: block.id === "muxN" ? "Multiplexer" : block.name,
                    description: libraryDescriptions[block.id] ?? block.description,
                    icon: block.icon,
                    isCore: isCore
                }]);
        }
    }

    const seedBlocks = () => {
        // Ports
        addBlock(InPort, true);
        addBlock(OutPort, true);

        // Arithmetic
        addBlock(Adder, true);
        addBlock(Subtractor, true);
        addBlock(Multiplier, true);
        addBlock(Gain, true);
        addBlock(Negate, true);
        addBlock(Abs, true);
        addBlock(Quantize, true);

        // Bit operations
        addBlock(BitShiftLeft, true);
        addBlock(BitShiftRight, true);
        addBlock(BitConcat, true);
        addBlock(BitSlice, true);
        addBlock(BitRotate, true);

        // Logic
        addBlock(LogicalAnd, true);
        addBlock(LogicalOr, true);
        addBlock(LogicalXor, true);
        addBlock(Compare, true);
        addBlock(LogicalNot, true);

        // Routing
        addBlock(RealImagToComplex, true);
        addBlock(ComplexToRealImag, true);
        addBlock(LanePack, true);
        addBlock(LaneUnpack, true);
        addBlock(Mux2, true);
        addBlock(MuxN, true);
        addBlock(Demux2, true);
        addBlock(MultiportSwitch, true);

        // Sources / Sinks
        addBlock(Constant, true);
        addBlock(ROM, true);
        addBlock(RAM, true);
        addBlock(SimpleDualRAM, true);
        addBlock(DualRAM, true);
        addBlock(TrueDualRAM, true);
        addBlock(Ground, true);
        addBlock(Terminate, true);

        // Sequential
        addBlock(Delay, true);
        addBlock(Accumulator, true);
        addBlock(FIR, true);

        // DSP
        addBlock(FFT, true);
        addBlock(CORDIC, true);
        addBlock(NCO, true);

        // Custom
        addBlock(Blackbox, true);
    }

    const importBlockFromFile = (_event: any) => {
        console.warn('Importing Blocks is currently unsupported.');
    }

    useEffect(() => {
        seedBlocks();
    }, [])

    return {
        blockDescriptors,
        importBlockFromFile
    }
}

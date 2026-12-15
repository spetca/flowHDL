import type { IPortEditable, TDataType } from "../interfaces/IPort.ts";

/**
 * Format a port type as a human-readable string following common DSP conventions:
 *
 *   int    → s16 / u8   (signed/unsigned integer)
 *   fixed  → sQ1.15     (Q format: sign + integer bits . fraction bits)
 *            Most common: sQ1.15 = 16-bit signed, 15 fractional bits (audio DSP standard)
 *   float  → f16 / f32 / f64 (IEEE 754 half/single/double)
 *
 * Parallelization >1 appended as ×N.
 */
export function formatPortType(port: Partial<IPortEditable>): string {
    const {
        dataType = "int",
        widthValue = 16,
        signed = true,
        fractionBits = 0,
        parallelization = 1,
    } = port;

    const sign = signed ? "s" : "u";
    let base: string;

    if (dataType === "complex") {
        // Complex: show component type with 'c' prefix, e.g. csQ1.15 or cs16
        const innerFixed = fractionBits > 0;
        if (innerFixed) {
            const intBits = widthValue - fractionBits - (signed ? 1 : 0);
            base = `c${sign}Q${Math.max(0, intBits)}.${fractionBits}`;
        } else {
            base = `c${sign}${widthValue}`;
        }
    } else if (dataType === "float") {
        if (widthValue === 16) base = "f16";
        else if (widthValue === 64) base = "f64";
        else base = "f32";
    } else if (dataType === "fixed") {
        const intBits = widthValue - fractionBits - (signed ? 1 : 0);
        base = `${sign}Q${Math.max(0, intBits)}.${fractionBits}`;
    } else {
        base = `${sign}${widthValue}`;
    }

    return parallelization > 1 ? `${base}×${parallelization}` : base;
}

/** Common Q-format presets for the type selector quick-picks */
export const Q_PRESETS: Array<{ label: string; dataType: TDataType; widthValue: number; fractionBits: number; signed: boolean }> = [
    { label: "sQ1.15",  dataType: "fixed", widthValue: 16, fractionBits: 15, signed: true  },
    { label: "sQ8.7",   dataType: "fixed", widthValue: 16, fractionBits: 7,  signed: true  },
    { label: "sQ15.16", dataType: "fixed", widthValue: 32, fractionBits: 16, signed: true  },
    { label: "uQ0.16",  dataType: "fixed", widthValue: 16, fractionBits: 16, signed: false },
    { label: "s16",     dataType: "int",   widthValue: 16, fractionBits: 0,  signed: true  },
    { label: "u16",     dataType: "int",   widthValue: 16, fractionBits: 0,  signed: false },
    { label: "s32",     dataType: "int",   widthValue: 32, fractionBits: 0,  signed: true  },
    { label: "f32",     dataType: "float", widthValue: 32, fractionBits: 0,  signed: true  },
    { label: "f64",     dataType: "float", widthValue: 64, fractionBits: 0,  signed: true  },
];

import type {TModuleConfig} from "../types/TModuleConfig.ts";

/** Flow has one clock. The compiler's CANONICAL_CLOCKING states the same and accepts nothing else. */
export const CLOCKING: NonNullable<TModuleConfig["clocking"]> = {
    domains: [{
        id: "sync",
        edge: "rising",
        reset: {mode: "synchronous", polarity: "active_high"},
    }],
};

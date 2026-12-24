import type catalog from "../../../schemas/block-contracts.v1.json";

export type TBlockId = keyof typeof catalog.blocks;

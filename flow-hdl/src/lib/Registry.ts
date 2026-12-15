import {Block} from "../containers/Block.ts";

export class Registry {
    registry: Map<string, () => Block>

    constructor() {
        this.registry = new Map<string, () => Block>();
    }

    add(key: string, blockGenerator: () => Block) {
        if (this.registry.has(key)) {
            return false;
        }

        console.log(`${key} block added to registry!`);

        this.registry.set(key, blockGenerator);

        return true;
    }

    get(key: string): () => Block {
        const item = this.registry.get(key);

        if (!item) {
            throw new Error(`Unable to find item in registry with key ${key}`);
        }

        return item;
    }
}

const registry = new Registry();
export default registry;
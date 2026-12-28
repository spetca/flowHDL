import {applyExampleLayout} from '../../lib/ExampleLayout.ts';
import { useEffect, useState } from "react";
import { Module } from "../../containers/Module.ts";
import { TLibraryDescriptor } from "../../types/TLibraryProps.ts";
import type { TFlowProject, TModuleConfig } from "../../types/TModuleConfig.ts";
import registry from "../../lib/Registry.ts";
import { emitter } from "../../events/Emitter.ts";
import {pinLibrarySnapshot} from "../../lib/LibrarySubsystem.ts";
import {customModuleConfig} from "../../lib/CustomModule.ts";
import {useModuleFolders} from "./useModuleFolders.ts";
import {libraryDescriptions,isStandardModule} from '../../lib/LibraryOrganization.ts';

import catalog from 'virtual:example-layouts';

// Bundled examples can include saved stimuli alongside the hardware graph.
type BundledModule = TModuleConfig & Pick<TFlowProject, "simState">;

export async function loadModuleConfig(entry: typeof catalog[number]): Promise<BundledModule> {
    const [config, layout] = await Promise.all([
        fetch('./' + entry.file).then(response => {
            if (!response.ok) throw Error('Could not open ' + entry.name);
            return response.json();
        }),
        entry.layout(),
    ]);
    applyExampleLayout(config.graph, layout);
    return config;
}

export const moduleHooks = (editing: boolean) => {
    const custom = useModuleFolders(editing);
    const [moduleDescriptors, setModuleDescriptors] = useState<TLibraryDescriptor[]>([]);

    const addModule = (config: TModuleConfig, isCore: boolean) => {
        const key = isCore ? config.id : crypto.randomUUID();
        const module = new Module(config);

        if (registry.add(key, () => new Module(config)) && (!isCore || isStandardModule(config.id))) {
            setModuleDescriptors(descriptors => [
                ...descriptors,
                {
                    id: key,
                    name: ({difi_core:'DIFI duplex core',difi_rx:'DIFI receiver',difi_framer:'DIFI framer',difi_pack:'DIFI I/Q packer',difi_time:'DIFI timebase',difi_axil:'DIFI AXI-Lite transmitter',difi_tx:'DIFI transmitter',nco_complex:'NCO · tuning word to complex',phase_to_complex:'Phase → complex',nco_address:'Phase address decoder'} as Record<string,string>)[config.id] ?? module.name,
                    description: (isCore ? libraryDescriptions[config.id] : undefined) ?? module.description,
                    icon: ({nco_complex:'NCO',phase_to_complex:'e^{j\\phi}',nco_address:'ADDR'} as Record<string,string>)[config.id] ?? module.icon,
                    isCore: isCore
                }]);
        }
    }

    const importModuleFromFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        try {
            const config = await customModuleConfig(await file.text());
            addModule(config, false);
        } catch (error) {
            emitter.emit("toast", { message: "Could not import " + file.name + ". " + String(error), type: "error" });
        }
    }

    useEffect(() => {
        if (!editing) return;
        let cancelled = false;
        // Register in small batches so hashing and cloning large IP never block Home.
        void (async () => {
            for (const entry of catalog) {
                if (cancelled) return;
                if (registry.registry.has(entry.id)) continue;
                try {
                    const config = await pinLibrarySnapshot(await loadModuleConfig(entry));
                    if (cancelled) return;
                    addModule(config, true);
                } catch (error) {
                    console.error('Could not load ' + entry.name, error);
                }
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        })();
        return () => { cancelled = true; };
    }, [editing])

    return {
        moduleDescriptors: [...moduleDescriptors, ...custom.entries],
        custom,
        importModuleFromFile
    }
}

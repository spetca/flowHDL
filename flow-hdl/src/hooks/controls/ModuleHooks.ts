import {applyExampleLayout, restoreExampleLayout} from '../../lib/ExampleLayout.ts';
import { useEffect, useState } from "react";
import { Module } from "../../containers/Module.ts";
import { TLibraryDescriptor } from "../../types/TLibraryProps.ts";
import { TModuleConfig } from "../../types/TModuleConfig.ts";
import registry from "../../lib/Registry.ts";
import { emitter } from "../../events/Emitter.ts";
import {pinLibrarySnapshot} from "../../lib/LibrarySubsystem.ts";
import {parseFlowDocument} from "../../lib/FlowFormat.ts";
import {libraryDescriptions,isStandardModule} from '../../lib/LibraryOrganization.ts';

import catalog from 'virtual:example-layouts';

export async function loadModuleConfig(entry: typeof catalog[number]): Promise<TModuleConfig> {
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
    const [moduleDescriptors, setModuleDescriptors] = useState<TLibraryDescriptor[]>([]);

    const addModule = async (source: TModuleConfig, isCore: boolean, registryId = source.id) => {
        const config = {...await pinLibrarySnapshot(source), id: registryId};
        const module = new Module(config);

        if (registry.add(module.id, () => new Module(config)) && (!isCore || isStandardModule(source.id))) {
            setModuleDescriptors(descriptors => [
                ...descriptors,
                {
                    id: module.id,
                    name: ({difi_core:'DIFI duplex core',difi_rx:'DIFI receiver',difi_framer:'DIFI framer',difi_pack:'DIFI I/Q packer',difi_time:'DIFI timebase',difi_axil:'DIFI AXI-Lite transmitter',difi_tx:'DIFI transmitter',nco_complex:'NCO · tuning word to complex',phase_to_complex:'Phase → complex',nco_address:'Phase address decoder'} as Record<string,string>)[source.id] ?? module.name,
                    description: (isCore ? libraryDescriptions[source.id] : undefined) ?? module.description,
                    icon: ({nco_complex:'NCO',phase_to_complex:'e^{j\\phi}',nco_address:'ADDR'} as Record<string,string>)[source.id] ?? module.icon,
                    isCore: isCore
                }]);
        }
    }

    // Since we want to support clients adding a module multiple times, we append the id field of the module with
    // a timestamp for uniqueness.
    const importModuleFromFile = (event: any) => {
        const file = event.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async (e) => {
            try {
                const config = parseFlowDocument((e.target as FileReader).result as string).document;

                await restoreExampleLayout(config.graph);
                if (config.id != null) {
                    await addModule({
                        ...config,
                        format: "flow-ir",
                    }, false, `${config.id}_${Date.now()}` as TModuleConfig["id"]);
                } else {
                    throw new Error('Id property must be set for client specified modules.');
                }
            } catch (error) {
                console.error("Error importing module:", error);
                emitter.emit("toast", { message: "Error importing module. Please check the file format.", type: "error" });
            }
        };
        reader.readAsText(file);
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
                    const config = await loadModuleConfig(entry);
                    if (cancelled) return;
                    await addModule(config, true);
                } catch (error) {
                    console.error('Could not load ' + entry.name, error);
                }
                await new Promise(resolve => setTimeout(resolve, 0));
            }
        })();
        return () => { cancelled = true; };
    }, [editing])

    return {
        moduleDescriptors,
        importModuleFromFile
    }
}

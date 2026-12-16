import {applyExampleLayout, restoreExampleLayout} from '../../lib/ExampleLayout.ts';
import { useEffect, useState } from "react";
import { Module } from "../../containers/Module.ts";
import { TLibraryDescriptor } from "../../types/TLibraryProps.ts";
import { TModuleConfig } from "../../types/TModuleConfig.ts";
import registry from "../../lib/Registry.ts";
import { emitter } from "../../events/Emitter.ts";
import {pinLibrarySnapshot} from "../../lib/LibrarySubsystem.ts";
import {parseFlowDocument} from "../../lib/FlowFormat.ts";
import {isStandardModule} from '../../lib/LibraryOrganization.ts';

const importModule = async (fileName: string) => {
    try {
        const response = await fetch(fileName);
        return await response.json();
    } catch (error) {
        console.error(`Error importing module ${fileName}:`, error);
    }
};

async function readModules(): Promise<TModuleConfig[]> {
    // In development the first request computes every layout. Let the shell
    // mount before requesting it, so opening local projects never waits on ELK.
    const {default: layouts} = await import('virtual:example-layouts');
    // Relative to index.html: /coreModules incorrectly points at filesystem root
    // when the production Electron renderer runs from file://.
    const coreModuleFileNames = ['default_flow.json', 'frequency_translator.json', 'fir4_complex.json', 'nco_tone_gen.json', 'complex_pipeline.json', 'nco_address.json', 'phase_to_complex.json', 'nco_complex.json', 'circular_buffer.json', 'fir_filter.json', 'hopping_receiver.json', 'channel_fir30.json', 'boxcar_moving_sum.json', 'cic_decimator.json', 'cordic_rotator.json', 'iir_average.json', 'halfband_filter.json', 'rounding_modes.json', 'dds_synthesizer.json', 'quadrature_oscillator.json', 'waveform_generator.json', 'programmable_fir.json', 'lowpass_iir.json', 'serial_fir.json', 'fft_64.json', 'lms_filter.json', 'nlms_filter.json', 'complex_lms.json', 'divider_restoring.json', 'integer_sqrt.json', 'booth_multiplier.json', 'csd_multiplier.json', 'carry_save_adder.json', 'bcd_converter.json', 'da_fir.json', 'reciprocal_newton.json', 'cordic_sincos.json'];
    const modulePromises = coreModuleFileNames.filter(file => layouts[file]).map(async file => {
        const config = await importModule('./coreModules/'+file);
        if (config?.graph) applyExampleLayout(config.graph, layouts[file]);
        return config;
    });

    const modules = (await Promise.all(modulePromises)).filter(Boolean);
    if (!modules.length) throw new Error("No bundled examples loaded");
    return modules;
}

let pending: Promise<TModuleConfig[]> | undefined;
export function loadModuleConfigs() {
    return pending ??= readModules().catch(error => {
        pending = undefined;
        throw error;
    });
}

export const moduleHooks = (moduleConfigs: TModuleConfig[]) => {
    const [moduleDescriptors, setModuleDescriptors] = useState<TLibraryDescriptor[]>([]);

    const addModule = async (source: TModuleConfig, isCore: boolean, registryId = source.id) => {
        const config = {...await pinLibrarySnapshot(source), id: registryId};
        const module = new Module(config);

        if (registry.add(module.id, () => new Module(config)) && (!isCore || isStandardModule(source.id))) {
            setModuleDescriptors(descriptors => [
                ...descriptors,
                {
                    id: module.id,
                    name: ({nco_complex:'NCO · tuning word to complex',phase_to_complex:'Phase → complex',nco_address:'Phase address decoder'} as Record<string,string>)[source.id] ?? module.name,
                    description: module.description,
                    icon: ({nco_complex:'NCO',phase_to_complex:'e^{j\\phi}',nco_address:'ADDR'} as Record<string,string>)[source.id] ?? module.icon,
                    isCore: isCore
                }]);
        }
    }

    const seedModules = () => {
        const validModules = moduleConfigs.filter(m => !!m);
        validModules.forEach(m => { void addModule(m, true).catch(error => {
            console.error("Unable to load library snapshot", error);
        }); });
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
        seedModules();
    }, [moduleConfigs])

    return {
        moduleDescriptors,
        importModuleFromFile
    }
}

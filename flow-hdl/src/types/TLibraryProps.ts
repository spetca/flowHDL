import {TActivePanel} from "./TActivePanel.ts";

export type TLibraryDescriptor = {
    id: string
    name: string
    description: string
    icon: string
    isCore: boolean
}

export type TLibraryProps = {
    activePanel: TActivePanel
    descriptors: TLibraryDescriptor[]
    importFromFile: any
}
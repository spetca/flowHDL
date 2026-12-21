/// <reference types="vite/client" />
declare module 'virtual:example-layouts' {
    const layouts: {
        file: string
        id: import('./types/TModuleConfig.ts').TModuleConfig['id']
        name: string
        description: string
        count: number
        nodes: string[]
        layout: () => Promise<import('./lib/ExampleLayout.ts').ExampleLayout>
    }[]
    export default layouts
}

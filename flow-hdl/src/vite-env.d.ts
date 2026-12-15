/// <reference types="vite/client" />
declare module 'virtual:example-layouts' {
    const layouts: Record<string,import('./lib/ExampleLayout.ts').ExampleLayout>
    export default layouts
}

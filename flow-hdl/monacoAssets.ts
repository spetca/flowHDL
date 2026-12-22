import type {Plugin} from 'vite';

// Monaco includes a frozen copy of DOMPurify in both its AMD and ESM builds.
// Bundle the ESM editor with the sanitizer from our lockfile. The notices
// plugin collects the license files for both packages.
export function monacoAssets(): Plugin {
    return {
        name: 'flow-local-monaco',
        config: () => ({
            resolve: {
                alias: [{find: /^\.\/dompurify\/dompurify\.js$/, replacement: 'dompurify'}],
            },
            optimizeDeps: {exclude: ['monaco-editor']},
        }),
        generateBundle() {
            const modules = Array.from(this.getModuleIds(), id => id.replaceAll('\\', '/'));
            if (modules.some(id => id.endsWith('/dompurify/dompurify.js')) ||
                !modules.some(id => id.includes('/node_modules/dompurify/dist/'))) {
                this.error('The editor must use the installed DOMPurify package.');
            }
        },
    };
}

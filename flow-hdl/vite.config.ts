import {exampleLayouts} from "./exampleLayouts"
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'
import {monacoAssets} from './monacoAssets'
import {bundleEvidence} from './bundleEvidence'
import {bundledNotices} from './bundledNotices'

export default defineConfig({
    esbuild: {
        supported: { 'top-level-await': true },
    },
    plugins: [
        bundleEvidence('renderer'),
        exampleLayouts(),
        bundledNotices(),
        monacoAssets(),
        react(),
        electron([
            {
                // Main process
                entry: 'electron/main.ts',
                vite: {
                    plugins: [bundleEvidence('main')],
                    build: {
                        outDir: 'dist-electron',
                        rollupOptions: {
                            external: ['electron'],
                        },
                    },
                },
            },
            {
                // Preload script
                entry: 'electron/preload.ts',
                onstart(options) {
                    // Reload the renderer on preload change instead of restarting Electron
                    options.reload()
                },
                vite: {
                    plugins: [bundleEvidence('preload'), {
                        name: 'sandbox-preload',
                        config(config) {
                            // Replace the Electron plugin's ES format instead of merging arrays.
                            if (config.build?.lib) config.build.lib.formats = ['cjs']
                        },
                    }],
                    build: {
                        outDir: 'dist-electron',
                        rollupOptions: {
                            output: {format:'cjs', entryFileNames:'preload.js'},
                            external: ['electron'],
                        },
                    },
                },
            },
        ]),
        renderer(),
    ],
})

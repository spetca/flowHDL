import {lazy, Suspense} from 'react';
import type {EditorProps} from '@monaco-editor/react';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';

// Load the editor on first use. Keep the language workers local for file:// builds.
const Editor = lazy(() => {
    self.MonacoEnvironment = {
        globalAPI: true,
        getWorker: (_, label) => label === 'json' ? new JsonWorker() : new EditorWorker(),
    };
    return import('../lib/monaco.ts');
});

export default function CodeEditor(props: EditorProps) {
    return <Suspense fallback={null}><Editor {...props}/></Suspense>;
}

import type {TTest} from '../types/TTest.ts'
import {emitter} from '../events/Emitter.ts'

export async function storeTestRun(projectPath:string, test:TTest, files:Record<string,string>) {
    try {
        if (!window.electronAPI?.saveProjectRun) throw Error('Restart the desktop app for automatic run storage.')
        const manifest = {...JSON.parse(files['manifest.json']), test:{id:test.id,name:test.name}}
        const savedRunPath = await window.electronAPI.saveProjectRun(projectPath,test.id,{
            ...files, 'manifest.json':JSON.stringify(manifest)
        })
        emitter.emit('project_files_changed')
        return {savedRunPath, storageError:undefined}
    } catch (error) {
        const storageError = 'Run remains unsaved: '+String(error)
        emitter.emit('toast',{type:'error',message:storageError})
        return {storageError, savedRunPath:undefined}
    }
}

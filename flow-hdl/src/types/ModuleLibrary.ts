/** Local library locations are never part of a saved design. */
export type ModuleSource = {
    folder: string
    file: string
    relative: string
    tests: number
}

export type ModuleFolder = {
    path: string
    modules: Array<{name: string; file: string; relative: string; tests: number}>
    issues: string[]
}

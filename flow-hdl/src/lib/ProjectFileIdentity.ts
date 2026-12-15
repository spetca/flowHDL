import {parseFlowDocument} from "./FlowFormat.ts";

/** Only explicit project documents at .flow paths are live autosave targets. */
export function projectFileIdentity(path: string, content: string) {
    const parsed = parseFlowDocument(content);
    const projectPath = /\.flow$/i.test(path) && parsed.kind === "project" ? path : null;
    return {parsed, projectPath};
}

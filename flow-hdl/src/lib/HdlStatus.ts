import type {TFileMeta} from "../hooks/controls/FileManagerHooks.ts";

export function hdlStatus(files:TFileMeta[], designHash:string|undefined, generating:boolean, error:string|null) {
    if (generating) return "Generating HDL…";
    if (error) return "HDL export failed";
    const verilog = files.filter(file => file.fileName.endsWith(".v"));
    if (!verilog.length) return "HDL not generated";
    const checked = verilog.filter(file => file.completeExport);
    if (!checked.length) return "HDL unverified";
    if (!designHash) return "Checking HDL…";
    return checked.every(file => file.designHash === designHash) ? "HDL up to date" : "HDL out of date";
}
export type HdlStatus = ReturnType<typeof hdlStatus>;

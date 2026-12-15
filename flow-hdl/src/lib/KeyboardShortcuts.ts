export const KEYBOARD_SHORTCUTS = [
    {key: "Shift + drag", description: "Select multiple blocks"},
    {key: "Ctrl/⌘ S", description: "Save project or active file"},
    {key: "Ctrl/⌘ D", description: "Generate HDL"},
    {key: "Double-click module", description: "Configure masked module; open unmasked subsystem"},
    {key: "Ctrl/⌘ L", description: "View library: open selected module internals"},
    {key: "Space", description: "Fit graph to view"},
    {key: "Ctrl/⌘ +", description: "Zoom in"},
    {key: "Ctrl/⌘ -", description: "Zoom out"},
    {key: "Ctrl/⌘ C", description: "Copy selection"},
    {key: "Ctrl/⌘ V", description: "Paste selection"},
    {key: "Delete/Backspace", description: "Delete selection"},
] as const;

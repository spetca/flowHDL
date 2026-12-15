import React from "react";
import { Settings, Home } from "lucide-react";
import ConnectionBadge from "./ConnectionBadge";

type Props = {
    generationError: string | null
    projectPath: string | null
    onOpenSettings: () => void
    onGoHome: () => void
    exampleName?: string
    saveCopy: () => void
}

// macOS traffic lights take ~80px. Expose platform synchronously via preload.
const isMac = window.electronAPI?.platform === 'darwin'

// CSS for drag region — applied to the navbar background, no-drag on interactive children
const dragStyle = window.electronAPI
    ? { WebkitAppRegion: 'drag' } as React.CSSProperties
    : undefined
const noDragStyle = window.electronAPI
    ? { WebkitAppRegion: 'no-drag' } as React.CSSProperties
    : undefined

const Navbar = ({
    generationError,
    projectPath, onOpenSettings, onGoHome, exampleName, saveCopy,
}: Props) => {
    // Derive a friendly project label from the path
    const projectParts = projectPath?.replaceAll('\\', '/').split('/')
    const projectLabel = projectParts
        ? projectParts[projectParts.length - 2] ?? projectParts[projectParts.length - 1]
        : null
    return (
        <div className="flex-shrink-0 border-b border-border bg-panel z-10" style={dragStyle}>
            <div
                className="flex items-center gap-3 h-10"
                style={{ paddingLeft: isMac ? 84 : 16, paddingRight: 16 }}
            >
                {/* Home button */}
                <button
                    onClick={onGoHome}
                    title="Home"
                    style={noDragStyle}
                    className="p-1 text-gray-600 hover:text-gray-300 transition-colors"
                >
                    <Home className="w-3.5 h-3.5" />
                </button>

                {/* Brand */}
                <span role="img" aria-label="FlowHDL" className="flow-wordmark" style={{maskImage:'url(./branding/flowhdl.svg)',width:91}} />
                <div className="w-px h-4 bg-border" />

                {/* Project name */}
                {projectLabel ? (
                    <span className="text-xs text-gray-500 truncate max-w-[480px]" title={projectPath ?? ''}>
                        {projectLabel}
                    </span>
                ) : (
                    <>
                        <span className="text-xs text-[var(--muted)] truncate">{exampleName ? exampleName + ' · Example' : 'Unsaved'}</span>
                        <button style={noDragStyle} className="text-xs text-cyan whitespace-nowrap hover:underline" onClick={saveCopy}>
                            {exampleName ? 'Save copy' : 'Save'}
                        </button>
                    </>
                )}

                <div className="flex-1" />

                {/* Connection status */}
                <ConnectionBadge noDragStyle={noDragStyle} />

                <div className="w-px h-4 bg-border" />

                {/* Settings */}
                <button
                    onClick={onOpenSettings}
                    title="Settings"
                    style={noDragStyle}
                    className="p-1 text-gray-600 hover:text-gray-300 transition-colors"
                >
                    <Settings className="w-3.5 h-3.5" />
                </button>
            </div>

            {generationError && (
                <div className="px-4 py-1 text-[9px] text-red-400 bg-red-900/20 border-t border-red-800/40 font-mono">
                    {generationError}
                </div>
            )}
        </div>
    );
};

export default Navbar;

import {coverageByFile,formatCoverage,lineRanges,type LineCoverage} from '../../lib/LineCoverage.ts';

export default function CoverageReport({coverage,tests}:{coverage:LineCoverage;tests:string[]}) {
    const files=coverageByFile(coverage);
    return <details className="my-3 border-y border-border py-2 text-xs">
        <summary className="cursor-pointer text-cyan">Combined coverage report</summary>
        <p className="my-2">Verilator · {formatCoverage(coverage)} · Each instrumented line counts once.</p>
        <p className="mb-2 break-words text-[var(--muted)]">Included tests · {tests.join(', ')}</p>
        {!files ? <p>Rerun with coverage enabled to see file details.</p> :
            <table aria-label="Combined RTL coverage" className="w-full text-left">
                <thead><tr><th>Verilog file</th><th>Lines hit</th><th>Uncovered lines</th></tr></thead>
                <tbody>{files.map(file=><tr key={file.name} className="border-t border-border">
                    <td className="py-2 pr-4 font-mono">{file.name}</td>
                    <td className="pr-4 tabular-nums">{file.covered} / {file.total}</td>
                    <td className="break-words">{!file.total ? 'No instrumented lines' : lineRanges(file.missed) || 'None'}</td>
                </tr>)}</tbody>
            </table>}
    </details>;
}

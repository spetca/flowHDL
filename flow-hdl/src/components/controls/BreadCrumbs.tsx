import React from "react";
import { TBreadCrumbsProps } from "../../types/TBreadCrumbsProps.ts";

export const BreadCrumbs = ({ breadCrumbs, removeBreadCrumb }: TBreadCrumbsProps) => {

    return (
        <nav aria-label="Hierarchy breadcrumb" className="flex max-w-[60vw] items-center gap-1 overflow-x-auto rounded-lg border border-border bg-[var(--surface)] p-1 shadow-sm text-sm">
            {breadCrumbs.map((breadCrumb, level: number) => {
                const isLast = level === breadCrumbs.length - 1;

                return (
                    <React.Fragment key={level}>
                        {level > 0 && <span aria-hidden="true" className="text-[var(--muted)]">/</span>}
                        <button aria-current={isLast ? 'page' : undefined} disabled={isLast}
                            onClick={() => removeBreadCrumb(level)} title={breadCrumb.moduleName}
                            className="max-w-56 shrink-0 truncate rounded px-3 py-2 text-xs text-[var(--text)] enabled:hover:bg-cyan/10 disabled:text-cyan">
                            {breadCrumb.moduleName}
                        </button>
                    </React.Fragment>
                );
            })}
        </nav>
    );
};

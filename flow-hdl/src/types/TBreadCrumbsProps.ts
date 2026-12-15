import {TBreadCrumb} from "./TBreadCrumb.ts";

export type TBreadCrumbsProps = {
    breadCrumbs: TBreadCrumb[]
    removeBreadCrumb: (level: number) => void
}

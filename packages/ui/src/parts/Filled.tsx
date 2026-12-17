import type {ReactNode} from 'react'
import s from './Filled.module.css'

/**
 * A column that is one panel and scrolls by itself, such as a log or YAML: the panel is as high as the row
 */
export function Filled({children}: { children: ReactNode }) {
    return <div className={s.column}>{children}</div>
}

'use client'

import {useRef, useState, type ReactNode} from 'react'
import {Check, Copy} from 'lucide-react'
import Markdown, {type Components} from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {useWords} from '../i18n'
import {copyText} from '../lib/copy'
import {IconPush} from '../parts/Push'
import {targetOf, tidy, type Part} from './markdown'
import s from './Readme.module.css'

const PLUGINS = [remarkGfm, tidy]

const codeOf = ({value, children}: Part): string => value ?? children?.map(codeOf).join('') ?? ''

/**
 * A block of code, which people copy
 */
function Code({text, children}: { text: string, children: ReactNode }) {
    const {t} = useWords()
    const [copied, setCopied] = useState<boolean>(false)
    return (
        <div className={s.code}>
            <pre>{children}</pre>
            <span className={s.copy}><IconPush icon={copied ? Check : Copy} size={15} label={copied ? t.object.copied : t.object.copy} onPress={() => void copyText(text).then((done: boolean) => {
                if (!done) return
                setCopied(true)
                setTimeout(() => setCopied(false), 1600)
            })}/></span>
        </div>
    )
}

/**
 * The document of a chart. Somebody else wrote it: no HTML of it is drawn, no picture fetched, as that would tell another site who
 * reads it, and a link opens beside the page
 */
export default function Readme({text, label}: { text: string, label: string }) {
    const place = useRef<HTMLDivElement>(null)
    const goTo = (id: string): void => {
        const heading: HTMLElement | null = document.getElementById(id)
        if (heading && place.current?.contains(heading)) place.current.scrollTo({top: place.current.scrollTop + heading.getBoundingClientRect().top - place.current.getBoundingClientRect().top - 8, behavior: 'smooth'})
    }
    const [parts] = useState<Components>(() => ({
        //The page has the first two levels
        h1: ({id, children}) => <h3 id={id} data-level={1}>{children}</h3>,
        h2: ({id, children}) => <h4 id={id} data-level={2}>{children}</h4>,
        h3: ({id, children}) => <h5 id={id} data-level={3}>{children}</h5>,
        h4: ({id, children}) => <h6 id={id}>{children}</h6>,
        h5: ({id, children}) => <h6 id={id}>{children}</h6>,
        a: ({href, children}) => {
            const target = targetOf(href)
            if (!target) return <>{children}</>
            return 'outside' in target ? <a href={target.outside} target="_blank" rel="noopener noreferrer">{children}</a>
                : <a href={`#${target.heading}`} onClick={(event) => {
                    event.preventDefault()
                    goTo(target.heading)
                }}>{children}</a>
        },
        img: ({alt}) => alt ? <span>{alt}</span> : null,
        table: ({children}) => <div className={s.table} tabIndex={0}><table>{children}</table></div>,
        pre: ({node, children}) => <Code text={node ? codeOf(node as Part).replace(/\n$/, '') : ''}>{children}</Code>
    }))
    return <div ref={place} className={s.readme} role="region" aria-label={label} tabIndex={0}><Markdown remarkPlugins={PLUGINS} components={parts}>{text}</Markdown></div>
}

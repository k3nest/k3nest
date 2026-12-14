'use client'

import type {ReactNode} from 'react'
import type {LucideIcon} from 'lucide-react'
import {useWords} from '../i18n'
import {EmptyState} from '../overview/Empty'
import s from './Soon.module.css'

/**
 * A page that is not built yet says so, and what will be there. It never looks as if it were empty
 */
export function Soon({icon, title, text, children}: { icon: LucideIcon, title: string, text: string, children?: ReactNode }) {
    const {t} = useWords()
    return (
        <EmptyState icon={icon} title={title}>
            <p className={s.tag}>{t.pages.soon}</p>
            <p>{text}</p>
            <p className={s.until}>{t.pages.until}</p>
            {children}
        </EmptyState>
    )
}

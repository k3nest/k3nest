'use client'

import {CircleCheck, CircleMinus, Info, TriangleAlert, type LucideIcon} from 'lucide-react'
import type {Finding} from 'shared'
import {useWords, type Words} from '../i18n'
import s from './Findings.module.css'

const ICONS: Record<Finding['level'], LucideIcon> = {ok: CircleCheck, note: Info, warning: TriangleAlert, loss: CircleMinus, blocker: CircleMinus}

/**
 * What was found before something is done, a line each, with the things it is about
 */
export function Findings({findings, label}: { findings: Finding[], label: string }) {
    const words: Words = useWords()
    return (
        <ul className={s.list} aria-label={label}>
            {findings.map((finding: Finding) => {
                const Icon: LucideIcon = ICONS[finding.level]
                return (
                    <li key={`${finding.code}/${finding.params?.node}`} data-level={finding.level}>
                        <Icon size={15} strokeWidth={2} aria-hidden/>
                        <span>{words.reasons.text(finding, words)}</span>
                    </li>
                )
            })}
        </ul>
    )
}

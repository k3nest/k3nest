'use client'

import type {ReactNode} from 'react'
import {ChevronRight} from 'lucide-react'
import {Button} from 'react-aria-components/Button'
import {Disclosure, DisclosurePanel} from 'react-aria-components/Disclosure'
import {cx} from '../lib/cx'
import s from './Fold.module.css'

/**
 * Something that is out of sight until somebody wants it
 * @param quiet in the colour of the text around it
 */
export function Fold({title, quiet, open, onOpen, className, children}: { title: string, quiet?: boolean, open?: boolean, onOpen?: (open: boolean) => void, className?: string, children: ReactNode }) {
    return (
        <Disclosure className={cx(s.fold, className)} data-quiet={quiet || undefined} isExpanded={open} onExpandedChange={onOpen}>
            <Button slot="trigger" className={cx('ctl', s.title)}><ChevronRight size={15} strokeWidth={2} aria-hidden/>{title}</Button>
            <DisclosurePanel className={s.panel}>{children}</DisclosurePanel>
        </Disclosure>
    )
}

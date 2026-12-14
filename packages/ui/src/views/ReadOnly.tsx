'use client'

import {useMay} from '../data/store'
import {useWords} from '../i18n'
import s from './OtherPages.module.css'

/**
 * Beside the name of a namespace, as the same person may change another one
 */
export function ReadOnly({namespace}: { namespace: string | undefined }) {
    const {t} = useWords()
    return useMay(namespace)(namespace) === false ? <span className={s.readOnly} title={t.change.readOnlyText}>{t.change.readOnly}</span> : null
}

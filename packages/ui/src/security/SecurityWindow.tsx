'use client'

import {useEffect, useState} from 'react'
import {TriangleAlert} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {labelsOfLevel, levelOf, SECURITY_LEVELS, type SecurityLevel, type Unfit} from 'shared/security'
import {reasonOf} from '../api/http'
import {KINDS, pathOfKind} from '../data/kinds'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import {Choice} from '../parts/Choice'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {tell} from '../shell/notice'
import {useUnfitText} from './Exposure'
import s from './Security.module.css'

/**
 * What the pods of a namespace may have of their node. It is read when the window opens, and somebody else's change in the meantime is
 * not overwritten
 */
export function SecurityWindow({namespace, onClose}: { namespace: string, onClose: () => void }) {
    const {t} = useWords()
    const textOf = useUnfitText()
    const [object, setObject] = useState<KubeObject>()
    const [level, setLevel] = useState<SecurityLevel>('privileged')
    const [unfit, setUnfit] = useState<{ level: SecurityLevel, pods: Unfit[] }>()
    const [saving, setSaving] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        let wanted: boolean = true
        orders().read(pathOfKind(KINDS.namespaces, undefined, namespace)).then((read: KubeObject) => {
            if (!wanted) return
            setObject(read)
            setLevel(levelOf(read) ?? 'privileged')
        }, (error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [namespace])
    const now: SecurityLevel | undefined = object && levelOf(object)
    useEffect(() => {
        if (level === 'privileged') return
        let wanted: boolean = true
        orders().manager!.unfit(namespace, level).then((pods: Unfit[]) => wanted && setUnfit({level, pods}), () => undefined)
        return () => {
            wanted = false
        }
    }, [namespace, level])
    const pods: Unfit[] = unfit?.level === level ? unfit.pods : []
    const save = (): void => {
        setSaving(true)
        setReason(undefined)
        orders().manager!.alter(KINDS.namespaces, object!, {...object!, metadata: {...object!.metadata, labels: {...object!.metadata.labels, ...labelsOfLevel(level)}}}).then(() => {
            tell(t.security.saved(namespace))
            onClose()
        }, (error: unknown) => {
            setReason(reasonOf(error))
            setSaving(false)
        })
    }
    return (
        <Window open firm={saving} onClose={() => saving || onClose()} title={t.security.titleOf(namespace)} width={520} foot={
            <div className={s.foot}><Push isDisabled={saving} onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={saving} isDisabled={!object || level === now} onPress={save}>{t.security.save}</Push></div>
        }>
            <div className={s.form}>
                <p className={s.dim}>{t.security.about}</p>
                {object ? <Choice<SecurityLevel> wide label={t.security.title} value={level} onChange={setLevel} options={SECURITY_LEVELS.map((id: SecurityLevel) => ({id, text: t.security.levelOf[id]}))}/> : null}
                {object ? <p>{t.security.noteOf[level]}{!now && level === 'privileged' ? t.security.undecided : ''}</p> : null}
                {pods.length ? <ul className={s.lines} role="status"><li><TriangleAlert size={15} strokeWidth={2} aria-hidden/><span>{t.security.unfit(textOf(pods))}</span></li></ul> : null}
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}

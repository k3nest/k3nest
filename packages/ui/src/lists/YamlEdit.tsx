'use client'

import {useState, type ReactNode} from 'react'
import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {Changes} from '../change/Changes'
import {Conflict} from '../change/orders'
import {differences, type Difference} from '../change/patch'
import {YamlEditor} from '../create/YamlEditor'
import {orders} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {tell} from '../shell/notice'
import {editable, editedOf, type Fault} from './text'
import s from '../change/ChangeWindow.module.css'

type Step = { at: 'form' } | { at: 'busy' } | { at: 'review', next: KubeObject, all: Difference[] } | { at: 'conflict', now: KubeObject, all: Difference[] }

/**
 * An object as YAML, to change: Kubernetes checks it, the person sees what it comes to, and only then it is saved
 */
export function YamlEdit({object, path, onClose, onSaved}: { object: KubeObject, path: string, onClose: () => void, onSaved: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const name: string = object.metadata.name
    //What was read when the window was opened. What comes in meanwhile does not change the text under the hands
    const [base, setBase] = useState<KubeObject>(object)
    const [text, setText] = useState<string>(() => editable(object))
    const [step, setStep] = useState<Step>({at: 'form'})
    const [fault, setFault] = useState<Fault | 'none'>()
    const [reason, setReason] = useState<Reason>()
    const [saving, setSaving] = useState<boolean>(false)
    const failed = (error: unknown): void => {
        if (error instanceof Conflict) {
            const now = error.found as KubeObject
            return setStep({at: 'conflict', now, all: differences(base, now, true)})
        }
        setReason(reasonOf(error))
        setStep({at: 'form'})
    }
    const check = (): void => {
        setReason(undefined)
        const read = editedOf(text, base)
        if ('fault' in read) return setFault(read.fault)
        setFault(undefined)
        setStep({at: 'busy'})
        orders().manager!.replace(path, base, read.object, true).then((all: Difference[]) => {
            if (all.length) return setStep({at: 'review', next: read.object, all})
            setFault('none')
            setStep({at: 'form'})
        }, failed)
    }
    const save = (next: KubeObject): void => {
        setSaving(true)
        orders().manager!.replace(path, base, next, false).then(() => {
            tell(t.edit.saved)
            onSaved()
            onClose()
        }, failed).finally(() => setSaving(false))
    }
    const again = (now: KubeObject): void => {
        setBase(now)
        setText(editable(now))
        setStep({at: 'form'})
    }
    const foot: ReactNode = step.at === 'review' ? <><Push onPress={() => setStep({at: 'form'})}>{t.edit.back}</Push><Push look="main" isPending={saving} onPress={() => save(step.next)}>{t.edit.save}</Push></>
        : step.at === 'conflict' ? <><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" onPress={() => again(step.now)}>{t.edit.again}</Push></>
            : <><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={step.at === 'busy'} onPress={check}>{t.edit.next}</Push></>
    return (
        <Window open onClose={onClose} title={t.edit.yamlTitle(name)} width={step.at === 'form' || step.at === 'busy' ? 960 : 720} tall foot={<div className={s.foot}>{foot}</div>}>
            <div className={s.body}>
                {step.at === 'review' ? <><p className={s.text}>{t.edit.review}</p><Changes all={step.all}/></>
                    : step.at === 'conflict' ? <><p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.edit.conflict}</p><Changes all={step.all}/></>
                        : <div className={s.yaml}><YamlEditor value={text} onChange={setText} label={t.edit.yamlTitle(name)}/></div>}
                {fault ? <p className={s.wrong} role="alert">{fault === 'none' ? t.edit.none : fault.what === 'syntax' ? t.edit.fault.syntax(fault.line, fault.text) : t.edit.fault[fault.what]}</p> : null}
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{words.reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </div>
        </Window>
    )
}

export default YamlEdit

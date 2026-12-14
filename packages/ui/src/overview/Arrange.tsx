'use client'

import {useRef, useState} from 'react'
import {Check, ChevronDown} from 'lucide-react'
import {Checkbox} from 'react-aria-components/Checkbox'
import type {Layer, LayerGuess} from 'shared/health'
import {reasonOf} from '../api/http'
import type {Target} from '../change/orders'
import {orders} from '../data/store'
import {signal} from '../lib/signal'
import {useWords, type Words} from '../i18n'
import {MenuPush, Window} from '../parts/Float'
import {MiddleText} from '../parts/MiddleText'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import s from './Arrange.module.css'

/**
 * Opened from the header, while the page is not grouped by layer
 */
export const arranging = signal()

//task and other are where things go that have no layer: they are never written
const CHOICES: readonly Exclude<Layer, 'task' | 'other'>[] = ['gateway', 'web', 'service', 'middleware', 'persistence', 'monitoring', 'cloud']

function Preview({namespace, onDone}: { namespace: string, onDone: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const [guesses, setGuesses] = useState<LayerGuess[]>(() => orders().guessLayers(namespace))
    const [left, setLeft] = useState<ReadonlySet<string>>(new Set())
    const keyOf = ({kind, name}: LayerGuess): string => `${kind}/${name}`
    const picked: LayerGuess[] = guesses.filter((guess: LayerGuess) => !left.has(keyOf(guess)))
    const [done, setDone] = useState<number>()
    const [failed, setFailed] = useState<{ target: Target, error: unknown }[]>([])
    const total = useRef<number>(0)
    const close = (): void => arranging.set(false)
    const go = async (): Promise<void> => {
        total.current = picked.length
        setDone(0)
        const left = await orders().changeAll(picked.map(({kind, name, layer}: LayerGuess) => [{namespace, kind, name}, {what: 'layer', to: layer}]), setDone)
        onDone()
        if (left.length) setFailed(left)
        else close()
    }
    if (done !== undefined) {
        return (
            <Window open onClose={close} title={t.arrange.title} width={480} foot={<div className={s.foot}><Push onPress={close}>{t.action.close}</Push></div>}>
                <p className={s.progress} role="status"><StatusMark mark={done < total.current ? 'progress' : failed.length ? 'warning' : 'ok'} size={18} silent/><b className="num">{t.change.layered(done - failed.length, total.current)}</b></p>
                {failed.length ? (
                    <>
                        <p className={s.text}>{t.change.notLayered(failed.length)}</p>
                        <ul className={s.failed}>{failed.map(({target, error}) => <li key={`${target.kind}/${target.name}`}><b>{target.name}</b><span>{words.reasons.text(reasonOf(error), words)}</span></li>)}</ul>
                    </>
                ) : null}
            </Window>
        )
    }
    return (
        <Window open onClose={close} title={t.arrange.title} width={620} tall foot={
            <div className={s.foot}>
                <Push onPress={close}>{t.action.cancel}</Push>
                <Push look="main" isDisabled={!picked.length} onPress={() => void go()}>{t.arrange.submit(picked.length)}</Push>
            </div>
        }>
            <p className={s.text}>{t.arrange.text}</p>
            <ul className={s.list}>
                {guesses.map((guess: LayerGuess) => {
                    const key: string = keyOf(guess)
                    return (
                        <li key={key}>
                            <Checkbox className={s.check} isSelected={!left.has(key)} onChange={(on: boolean) => setLeft((before: ReadonlySet<string>) => {
                                const next: Set<string> = new Set(before)
                                if (on) next.delete(key)
                                else next.add(key)
                                return next
                            })}>
                                <span className={s.box} aria-hidden><Check size={13} strokeWidth={3}/></span>
                                <span className={s.name}><MiddleText text={guess.name}/><small>{t.arrange.because[guess.because]}</small></span>
                            </Checkbox>
                            <MenuPush label={t.grouping.layer} placement="bottom end" picked={[guess.layer]}
                                trigger={<Push small look="quiet">{t.layer[guess.layer]}<ChevronDown size={14} aria-hidden/></Push>}
                                sections={[{items: CHOICES.map((layer) => ({id: layer, text: t.layer[layer], act: () => setGuesses((before: LayerGuess[]) => before.map((each: LayerGuess) => each === guess ? {...guess, layer} : each))}))}]}/>
                        </li>
                    )
                })}
            </ul>
        </Window>
    )
}

/**
 * Puts the workloads of a namespace into layers, so that its page becomes a map: a proposal for each, which the person
 * accepts, changes or leaves out
 */
export function Arrange({namespace, onDone}: { namespace: string, onDone: () => void }) {
    return arranging.use() ? <Preview namespace={namespace} onDone={onDone}/> : null
}

'use client'

import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {FitAddon} from '@xterm/addon-fit'
import {Terminal, type ITheme} from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import {ClipboardPaste, Copy, ExternalLink, Maximize2, Minimize2, RotateCw} from 'lucide-react'
import type {Reason} from 'shared'
import {reasonOf} from '../api/http'
import type {TerminalPlace, TerminalTalk} from '../data/model'
import {orders} from '../data/store'
import {copyText} from '../lib/copy'
import {useLook, type Look} from '../lib/look'
import {useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import type {Ending} from './protocol'
import s from './TerminalView.module.css'

/**
 * 4.5:1 and more on the ground, for each theme
 */
const LIGHT: ITheme = {
    background: '#FFFFFF', foreground: '#20242C', cursor: '#304EB0', cursorAccent: '#FFFFFF', selectionBackground: '#C9D3F3', black: '#20242C', red: '#B01E33', green: '#1B6B4B', yellow: '#855300', blue: '#1F5FA8', magenta: '#8B2E7C', cyan: '#00687A', white: '#5F6775',
    brightBlack: '#5F6775', brightRed: '#B3261E', brightGreen: '#18704C', brightYellow: '#7A5900', brightBlue: '#304EB0', brightMagenta: '#7B3FA0', brightCyan: '#006B75', brightWhite: '#20242C'
}
const DARK: ITheme = {
    background: '#0D1015', foreground: '#DDE1EA', cursor: '#A9B9F5', cursorAccent: '#0D1015', selectionBackground: '#34436F', black: '#3A4150', red: '#F8A6AF', green: '#7EDDB2', yellow: '#F0BE72', blue: '#8FC1F5', magenta: '#EDA3E0', cyan: '#77D3E4', white: '#DDE1EA',
    brightBlack: '#8D95A5', brightRed: '#FFB8BF', brightGreen: '#9BEBC6', brightYellow: '#FFD58F', brightBlue: '#AFD2FA', brightMagenta: '#F5BDEB', brightCyan: '#9BE4F0', brightWhite: '#FFFFFF'
}

const isDark = ({theme}: Look): boolean => theme === 'dark' || theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches

const MAC: boolean = typeof navigator !== 'undefined' && /Mac|iP(hone|ad|od)/.test(navigator.platform)

/**
 * The keys a phone does not have
 */
const KEYS: readonly [label: string, sequence: string][] = [['Esc', '\x1b'], ['Tab', '\t'], ['←', '\x1b[D'], ['↑', '\x1b[A'], ['↓', '\x1b[B'], ['→', '\x1b[C'], ['|', '|'], ['/', '/'], ['-', '-'], ['~', '~']]

type State = { at: 'opening' } | { at: 'open' } | { at: 'ended', ending: Ending } | { at: 'refused', reason: Reason } | { at: 'left' }

/**
 * A terminal: a shell in a container or in a node, or the serial line of a node to look at. What was written stays when it has
 * ended, and only a person opens the next one
 */
export function TerminalView({place, tools, alone}: { place: TerminalPlace, tools?: ReactNode, alone?: string | false }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const look: Look = useLook()
    const {touch, size} = useScreen()
    const reads: boolean = 'what' in place && place.what === 'log'
    const key: string = JSON.stringify(place)
    const box = useRef<HTMLDivElement>(null)
    const frame = useRef<HTMLDivElement>(null)
    const terminal = useRef<Terminal>(undefined)
    const talk = useRef<TerminalTalk>(undefined)
    const fit = useRef<() => void>(() => undefined)
    const control = useRef<boolean>(false)
    const [held, setHeld] = useState<boolean>(false)
    const [state, setState] = useState<State>({at: 'opening'})
    const [turn, setTurn] = useState<number>(0)
    const [large, setLarge] = useState<boolean>(false)
    const [chosen, setChosen] = useState<boolean>(false)
    const hold = (next: boolean): void => {
        control.current = next
        setHeld(next)
    }
    const type = useCallback((text: string): void => {
        //Ctrl of the bar, for the next key
        const code: number = text.toUpperCase().charCodeAt(0)
        const meant: string = control.current && text.length === 1 && code >= 64 && code < 96 ? String.fromCharCode(code - 64) : text
        if (control.current) hold(false)
        talk.current?.send(meant)
    }, [])
    //The widget, once for this part of the page
    useEffect(() => {
        const made: Terminal = new Terminal({
            fontFamily: getComputedStyle(box.current!).fontFamily, fontSize: 13, lineHeight: 1.2, theme: isDark(look) ? DARK : LIGHT, cursorBlink: !reads, disableStdin: reads, scrollback: 10_000, convertEol: false,
            screenReaderMode: false, macOptionIsMeta: true, cursorInactiveStyle: reads ? 'none' : 'outline', minimumContrastRatio: 4.5
        })
        const fitter: FitAddon = new FitAddon()
        made.loadAddon(fitter)
        made.open(box.current!)
        made.onData(type)
        made.onResize(({cols, rows}) => talk.current?.resize(cols, rows))
        made.onSelectionChange(() => setChosen(made.hasSelection()))
        //Elsewhere than on a Mac, Ctrl C is both: it copies what is chosen, and is for the shell when nothing is
        made.attachCustomKeyEventHandler((event: KeyboardEvent) => {
            if (MAC || event.type !== 'keydown' || !event.ctrlKey || event.altKey || event.metaKey) return true
            const letter: string = event.key.toLowerCase()
            if (letter === 'c' && made.hasSelection()) {
                event.preventDefault()
                void copyText(made.getSelection()).then(() => made.focus())
                made.clearSelection()
                return false
            }
            //The browser pastes by itself
            return letter !== 'v'
        })
        fit.current = () => {
            if (box.current?.offsetWidth) fitter.fit()
        }
        const observer: ResizeObserver = new ResizeObserver(() => fit.current())
        observer.observe(box.current!)
        terminal.current = made
        //The letters are measured when they are there
        const family: string = made.options.fontFamily!
        void document.fonts.load(`13px ${family.split(',')[0]}`).then(() => {
            if (terminal.current !== made) return
            //Only another value is measured again
            made.options.fontFamily = 'monospace'
            made.options.fontFamily = family
            fit.current()
        }, () => undefined)
        fit.current()
        return () => {
            observer.disconnect()
            made.dispose()
            terminal.current = undefined
        }
        // The look is changed below, without another terminal
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reads, type])
    useEffect(() => {
        if (terminal.current) terminal.current.options.theme = isDark(look) ? DARK : LIGHT
    }, [look])
    //One shell for each turn
    useEffect(() => {
        const stop: AbortController = new AbortController()
        setState({at: 'opening'})
        //In development React does everything twice: the first one never begins
        const timer = setTimeout(() => {
            const made: Terminal = terminal.current!
            fit.current()
            orders().terminals!.open(place, {cols: made.cols, rows: made.rows}, (data: Uint8Array) => stop.signal.aborted || made.write(data), stop.signal).then(async (opened: TerminalTalk | undefined) => {
                if (stop.signal.aborted) return opened?.close()
                if (!opened) return setState({at: 'left'})
                talk.current = opened
                if (opened.opened) {
                    setState({at: 'open'})
                    opened.resize(made.cols, made.rows)
                    if (!touch && !reads) made.focus()
                }
                const ending: Ending = await opened.ended
                if (talk.current === opened) talk.current = undefined
                if (!stop.signal.aborted) setState({at: 'ended', ending})
            }, (error: unknown) => stop.signal.aborted || setState({at: 'refused', reason: reasonOf(error)}))
        }, 0)
        return () => {
            clearTimeout(timer)
            stop.abort()
        }
        // The key says which place it is
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, turn])
    useLayoutEffect(() => {
        const element: HTMLDivElement | null = frame.current
        if (element) element.style.setProperty('--from', `${Math.round(element.getBoundingClientRect().top + scrollY)}px`)
    }, [])
    useEffect(() => {
        fit.current()
        if (state.at === 'open' && !touch) terminal.current?.focus()
        // Only when it gets another size
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [large])
    //Closing a page of its own by a slip of the finger would end what runs in it
    useEffect(() => {
        if (alone !== undefined || state.at !== 'open' || reads) return
        const ask = (event: BeforeUnloadEvent): void => event.preventDefault()
        addEventListener('beforeunload', ask)
        return () => removeEventListener('beforeunload', ask)
    }, [alone, state.at, reads])
    const said = (): string => {
        switch (state.at) {
            case 'opening': return t.terminal.opening
            case 'open': return reads ? t.terminal.follows : t.terminal.open
            case 'left': return t.terminal.left
            case 'refused': return reasons.text(state.reason, words)
            case 'ended': return state.ending.how === 'exited' ? t.terminal.exited(state.ending.code ?? 0) : t.terminal[state.ending.how]
        }
    }
    const over: boolean = state.at === 'ended' || state.at === 'refused' || state.at === 'left'
    const raw: string | undefined = state.at === 'ended' ? state.ending.raw : state.at === 'refused' ? state.reason.raw : undefined
    const paste = (): void => {
        void navigator.clipboard?.readText().then((text: string) => {
            terminal.current?.paste(text)
            terminal.current?.focus()
        }, () => undefined)
    }
    return (
        <div ref={frame} className={s.terminal} data-large={large || undefined} data-narrow={size === 'compact' || undefined} data-page={alone === undefined || undefined} data-dark={isDark(look) || undefined}>
            <div className={s.bar}>
                {tools}
                <span className={s.state} role="status"><StatusMark mark={state.at === 'open' ? 'ok' : state.at === 'opening' ? 'progress' : state.at === 'ended' && state.ending.how === 'exited' || state.at === 'left' ? 'idle' : 'failed'} size={13} silent/>{said()}</span>
                <span className={s.right}>
                    {over ? <Push small look="main" icon={RotateCw} onPress={() => setTurn(turn + 1)}>{t.terminal.again}</Push> : null}
                    <IconPush icon={Copy} size={16} label={t.object.copy} isDisabled={!chosen} onPress={() => void copyText(terminal.current?.getSelection() ?? '')}/>
                    {reads || typeof navigator === 'undefined' || !navigator.clipboard?.readText ? null : <IconPush icon={ClipboardPaste} size={16} label={t.terminal.paste} isDisabled={state.at !== 'open'} onPress={paste}/>}
                    {alone ? <IconPush icon={ExternalLink} size={16} label={t.terminal.alone} onPress={() => void window.open(alone, '_blank')}/> : null}
                    {alone === undefined ? null : <IconPush icon={large ? Minimize2 : Maximize2} size={16} label={large ? t.logs.smaller : t.logs.larger} onPress={() => setLarge(!large)}/>}
                </span>
            </div>
            {raw ? <p className={s.raw}>{raw}</p> : null}
            <div className={s.box} data-terminal><div ref={box}/></div>
            {touch && size !== 'wide' && !reads ? (
                <div className={s.keys} role="toolbar" aria-label={t.terminal.keys}>
                    {/* The field keeps the focus, or the keyboard would go away */}
                    <button type="button" aria-pressed={held} onPointerDown={(event) => event.preventDefault()} onClick={() => hold(!held)}>Ctrl</button>
                    {KEYS.map(([label, sequence]) => <button key={label} type="button" onPointerDown={(event) => event.preventDefault()} onClick={() => type(sequence)}>{label}</button>)}
                </div>
            ) : null}
        </div>
    )
}

export default TerminalView


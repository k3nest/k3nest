'use client'

import {useEffect, useRef, useState} from 'react'
import {Link, useGo} from '../lib/Link'
import {Plus} from 'lucide-react'
import {Button} from 'react-aria-components/Button'
import {TooltipTrigger} from 'react-aria-components/Tooltip'
import type {NodeView} from 'shared'
import type {NamespaceOverview, WorkloadGroup, WorkloadView} from 'shared/health'
import {useCanAdd, useKnown, useNodes, useNodeStates} from '../data/store'
import {useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {useWords} from '../i18n'
import {StatusMark} from '../parts/StatusMark'
import {Tip} from '../parts/Push'
import {besideName, type NodeState} from '../nodes/state'
import {setLens} from './lens'
import {nodeHref} from './nav'
import s from './NestStrip.module.css'

/**
 * How much of what is on the screen runs on a node, and how much of it nowhere else
 */
export function useCarried(node: string): { here: number, only: number } {
    const overview: NamespaceOverview | undefined | null = useKnown(useQuery('ns') ?? '', useQuery('group') as NamespaceOverview['grouping'] | undefined)
    let here: number = 0
    let only: number = 0
    for (const group of overview?.groups ?? [] as WorkloadGroup[]) {
        for (const one of group.workloads as WorkloadView[]) {
            if (!one.nodes.includes(node)) continue
            here++
            if (one.nodes.length === 1 && one.kind !== 'DaemonSet') only++
        }
    }
    return {here, only}
}

function Cell({node, state, named}: { node: NodeView, state: NodeState, named: boolean }) {
    const words = useWords()
    const {t} = words
    const go = useGo()
    const {here, only} = useCarried(node.name)
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
    const held = useRef<boolean>(false)
    const [through, setThrough] = useState<boolean>(false)
    const look = (next: boolean, after: number): void => {
        clearTimeout(timer.current)
        timer.current = setTimeout(() => {
            setThrough(next)
            setLens(next ? node.name : undefined)
        }, after)
    }
    useEffect(() => () => {
        clearTimeout(timer.current)
        setLens(undefined)
    }, [])
    return (
        <TooltipTrigger isOpen={through} onOpenChange={() => undefined}>
            <Button className={cx('ctl', s.cell)} data-named={named || undefined} data-outside={node.kind === 'external' || undefined} data-state={state.mark} aria-label={`${node.name}, ${t.node[state.word]}`}
                onHoverStart={() => look(true, 140)} onHoverEnd={() => look(false, 0)} onFocusChange={(focused: boolean) => {
                    if (!focused || document.activeElement?.matches(':focus-visible')) look(focused, 0)
                }}
                onPress={() => held.current ? held.current = false : go(nodeHref(node.name))}
                onPressStart={({pointerType}) => {
                    if (pointerType !== 'touch') return
                    //A finger has no hover: held down it looks through the node
                    timer.current = setTimeout(() => {
                        held.current = true
                        setThrough(true)
                        setLens(node.name)
                    }, 350)
                }}
                onPressEnd={({pointerType}) => {
                    if (pointerType === 'touch') look(false, held.current ? 1200 : 0)
                }}>
                <StatusMark mark={state.mark} size={named ? 12 : 14} silent/>
                <span>{named ? node.name : node.name.replace(/^node/, '')}</span>
            </Button>
            <Tip placement={named ? 'bottom' : 'right'}>
                <span className={s.card}>
                    <b>{node.name}</b> {t.node[state.word]}{state.reason ? <><br/>{words.reasons.text(besideName(state.reason), words)}</> : null}
                    {here ? <><br/>{t.lens.here(here)}{only ? <><br/>{t.lens.only(only)}</> : null}</> : null}
                </span>
            </Tip>
        </TooltipTrigger>
    )
}

/**
 * The nodes this container runs, where other consoles choose a cluster. A cell leads to its node; resting on it shows what
 * on the screen lives there. Machines that only belong to the cluster stand outside the nest
 */
export function NestStrip({form}: { form: 'side' | 'rail' | 'page' | 'low' }) {
    const {t} = useWords()
    const nodes: NodeView[] = useNodes()
    const states: Map<string, NodeState> = useNodeStates()
    const addable: boolean = useCanAdd()
    const named: boolean = form !== 'rail' && nodes.length <= 9
    //A phone sideways has no height for cells a finger can hit: the marks alone, and all of them lead to the nodes
    if (form === 'low') {
        return (
            <Link href="/nodes/" className={s.strip} data-form="low" aria-label={t.lens.nest}>
                {nodes.map((node: NodeView) => <StatusMark key={node.name} mark={states.get(node.name)!.mark} size={11}/>)}
            </Link>
        )
    }
    return (
        <nav className={s.strip} data-form={form} aria-label={t.lens.nest}>
            {nodes.map((node: NodeView) => <Cell key={node.name} node={node} named={named} state={states.get(node.name)!}/>)}
            {form === 'rail' || !addable ? null : <Link href="/nodes/?add=1" className={cx('ctl', s.add)} aria-label={t.nodes.add} title={t.nodes.add}><Plus size={15} strokeWidth={2} aria-hidden/></Link>}
        </nav>
    )
}

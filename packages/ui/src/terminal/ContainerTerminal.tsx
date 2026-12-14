'use client'

import {useState} from 'react'
import {ChevronDown, SquareTerminal} from 'lucide-react'
import type {KubeObject, PodView} from 'shared/health'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import {EmptyState} from '../overview/Empty'
import {MenuPush} from '../parts/Float'
import {Push} from '../parts/Push'
import {terminalHref} from '../shell/nav'
import {running, type Shell} from './choice'
import {TerminalView} from './TerminalView'
import s from './ContainerTerminal.module.css'

/**
 * A terminal in one of the containers of some pods. The one that was opened stays the one, whatever becomes of the pods:
 * only a person goes to another
 */
export function ContainerTerminal({namespace, pods, objects, wanted, onChoose}: { namespace: string, pods: PodView[], objects?: KubeObject[], wanted: Shell | undefined, onChoose: (shell: Shell) => void }) {
    const {t} = useWords()
    const [first, setFirst] = useState<Shell>()
    const all: { pod: PodView, containers: string[] }[] = pods.map((pod: PodView) => ({pod, containers: running(objects?.find(({metadata}: KubeObject) => metadata.name === pod.name) ?? orders().pod(namespace, pod.name))})).filter(({containers}) => containers.length)
    const best = all.find(({pod}) => pod.ready) ?? all[0]
    if (!wanted && !first && best) setFirst({pod: best.pod.name, container: best.containers[0]})
    const shell: Shell | undefined = wanted ?? first
    if (!shell) return <EmptyState icon={SquareTerminal} title={t.terminal.none}><p>{t.terminal.noneText}</p></EmptyState>
    const key: string = `${shell.pod}/${shell.container}`
    return (
        <TerminalView key={key} place={{namespace, ...shell}} alone={terminalHref(namespace, shell.pod, shell.container)} tools={(
            <MenuPush label={t.terminal.which} placement="bottom start" picked={[key]} trigger={<Push small className={s.pick}><span>{pods.length > 1 ? `${shell.pod} / ${shell.container}` : shell.container}</span><ChevronDown size={14} aria-hidden/></Push>}
                sections={all.map(({pod, containers}) => ({title: pod.name, items: containers.map((container: string) => ({id: `${pod.name}/${container}`, text: container, act: () => onChoose({pod: pod.name, container})}))}))}/>
        )}/>
    )
}

export default ContainerTerminal

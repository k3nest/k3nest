'use client'

import {useState} from 'react'
import {SquareTerminal} from 'lucide-react'
import type {NodeView} from 'shared'
import {useWords, type Words} from '../i18n'
import {EmptyState} from '../overview/Empty'
import {Push} from '../parts/Push'
import {nodeTerminalHref} from '../shell/nav'
import {TerminalView} from './TerminalView'
import s from './ContainerTerminal.module.css'

/**
 * A shell in a node. It can do everything there, and asks for the password: so it opens only when somebody says so
 */
export function NodeShell({node}: { node: NodeView }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [begun, setBegun] = useState<boolean>(false)
    const {allowed, reason} = node.can.console
    //One that is open stays, with what stands in it, also when the machine goes
    if (begun) return <TerminalView place={{node: node.name, what: 'shell'}} alone={nodeTerminalHref(node.name)} tools={<span className={s.where}><span>{node.name}</span></span>}/>
    return (
        <EmptyState icon={SquareTerminal} title={t.terminal.of(node.name)}>
            <p>{t.terminal.shellText(node.kind === 'external' ? 'k3nest' : 'ubuntu')}</p>
            {allowed || !reason ? null : <p>{reasons.text(reason, words)}</p>}
            <Push look="main" isDisabled={!allowed} onPress={() => setBegun(true)}>{t.terminal.start}</Push>
        </EmptyState>
    )
}

/**
 * What a machine writes to its serial line: there also when nothing else answers
 */
export function SerialLog({node}: { node: string }) {
    const {t} = useWords()
    return <div className={s.serial}><p>{t.terminal.serialText}</p><TerminalView place={{node, what: 'log'}} alone={false}/></div>
}

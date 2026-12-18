'use client'

import type {NodeView} from 'shared'
import type {KubeObject} from 'shared/health'
import type {UsageSeries} from 'shared/usage'
import {useHistory} from '../data/history'
import {claimOf, type Claim, type Used} from '../data/usage'
import {useWords} from '../i18n'
import {LEAST, UsageLine, type Reference} from '../parts/UsageLine'
import s from './PodDetail.module.css'

/**
 * The CPU and the memory of one pod or node over the last hours, beside each other
 */
function Pair({namespace, name, references}: { namespace?: string, name: string, references: (of: keyof Used) => Reference[] }) {
    const {t, format} = useWords()
    const history = useHistory(namespace, !namespace)
    if (!history) return null
    const series: UsageSeries | undefined = history.series[name]
    const chart = (of: keyof Used, label: string, text: (value: number) => string) => (
        <div className={s.history}>
            <small>{label}</small>
            <UsageLine label={label} at={series ? history.at : []} values={series?.[of] ?? []} every={history.every} text={text} references={references(of)} least={LEAST[of]}/>
        </div>
    )
    return (
        <section className={s.histories} aria-label={t.usage.title}>
            <h4>{t.usage.title}<small>{t.usage.note}</small></h4>
            <div className={s.pair}>
                {chart('cpu', t.usage.cpu, (value: number) => value < 1 ? format.cpu(value) : format.cores(value))}
                {chart('memory', t.usage.memory, (value: number) => format.bytes(value))}
            </div>
        </section>
    )
}

/**
 * What a pod used, beside what its containers request and may use at most
 */
export function PodHistory({object}: { object: KubeObject }) {
    const {t} = useWords()
    const references = (of: keyof Used): Reference[] => (['requests', 'limits'] as const).flatMap((which): Reference[] => {
        const claim: Claim | undefined = claimOf(object, which, of)
        //What some containers do not say would make it a wrong line
        return claim && !claim.open ? [{name: which === 'requests' ? t.usage.request : t.usage.limit, value: claim.sum}] : []
    })
    return <Pair namespace={object.metadata.namespace} name={object.metadata.name} references={references}/>
}

/**
 * What a node used, beside what its machine has
 */
export function NodeHistory({node}: { node: NodeView }) {
    const {t} = useWords()
    const capacity = node.kubernetes?.capacity
    const references = (of: keyof Used): Reference[] => capacity ? [{name: t.usage.capacity, value: of === 'cpu' ? capacity.cpus : capacity.memory * 1024 ** 2}] : []
    return <Pair name={node.name} references={references}/>
}

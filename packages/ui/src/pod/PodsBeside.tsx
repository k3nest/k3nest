'use client'

import type {ReactNode} from 'react'
import type {KubeObject, PodView} from 'shared/health'
import type {Revision} from '../change/orders'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList} from '../data/store'
import type {PodUse} from '../data/usage'
import {setQuery, useQuery} from '../lib/address'
import {belowHere} from '../lib/room'
import {useScreen} from '../lib/size'
import s from '../views/WorkloadPage.module.css'
import {PodCards, PodRows} from './PodCards'
import {PodDetail} from './PodDetail'
import {PodLog} from './PodLog'
import {logOf} from './steps'

interface PodsBesideProps {
    namespace: string
    /**
     * Whose pods they are
     */
    name: string
    owner: string
    title: ReactNode
    pods: PodView[]
    objects?: KubeObject[]
    usage: ReadonlyMap<string, PodUse>
    versions?: Revision[]
    terminals: boolean
    /**
     * What else is to say, below the pods
     */
    children?: ReactNode
}

/**
 * More than so many are a list that scrolls by itself, so that what is below it stays in sight
 */
const FEW: number = 3

/**
 * The pods on the left, and the chosen one beside them with all there is to it. Where there is no room beside them, a pod has
 * its own page
 */
export function PodsBeside({namespace, name, owner, title, pods, objects, usage, versions, terminals, children}: PodsBesideProps) {
    const {size, short} = useScreen()
    const beside: boolean = size !== 'compact' && size !== 'medium' && !short
    //A large screen has room for the log of the pod as well
    const three: boolean = size === 'ultra' && !short
    const wanted: string | undefined = useQuery('pod')
    //The one with a trouble first. One that has gone makes room for another
    const chosen: PodView | undefined = pods.find((each: PodView) => each.name === wanted) ?? pods.find(({mark}: PodView) => mark === 'failed' || mark === 'warning') ?? pods[0]
    const whole: ListState = useList(beside && chosen ? {path: pathOfKind(KINDS.pods, namespace), fieldSelector: `metadata.name=${chosen.name}`} : undefined)
    const object: KubeObject | undefined = chosen && (whole.items?.find(({metadata}: KubeObject) => metadata.name === chosen.name) ?? objects?.find(({metadata}: KubeObject) => metadata.name === chosen.name) ?? orders().pod(namespace, chosen.name))
    const many: boolean = beside && pods.length > FEW
    return (
        <div ref={belowHere} className={s.now} data-room={beside && !!chosen || undefined} data-beside={beside && !!chosen || undefined} data-three={three && !!chosen || undefined}>
            <div className={s.beside}>
                <section className={s.box} data-many={many || undefined}>
                    <h2>{title}</h2>
                    {beside ? <PodRows namespace={namespace} pods={pods} objects={objects} usage={usage} versions={versions} workload={name} chosen={chosen?.name} onChoose={(pod: string) => setQuery({pod})}/>
                        : <PodCards namespace={namespace} pods={pods} objects={objects} usage={usage} versions={versions} workload={name}/>}
                </section>
                {children}
            </div>
            {beside && chosen && object ? (
                <PodDetail key={chosen.name} object={object} view={chosen} owner={owner} head onEvents={() => setQuery({tab: 'events'})}
                    onLogs={(container: string, previous: boolean) => setQuery({...three ? {} : {tab: 'logs'}, log: logOf({pod: chosen.name, container, previous})})}
                    onTerminal={terminals ? (container: string) => setQuery({tab: 'terminal', shell: `${chosen.name}/${container}`}) : undefined}/>
            ) : null}
            {three && chosen && object ? <PodLog namespace={namespace} pod={chosen} object={object}/> : null}
        </div>
    )
}

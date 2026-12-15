'use client'

import {useCallback, useEffect, useState, type ReactNode} from 'react'
import {ChevronLeft, Plus, Puzzle} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {useKindRight} from '../change/rights'
import {creating} from '../create/creating'
import {isAdministrator} from '../create/where'
import {isCustom, KINDS, keyOfKind, pathOfKind, type Kind} from '../data/kinds'
import {orders, useReachable, useSnapshot} from '../data/store'
import {useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {Link, useGo} from '../lib/Link'
import {useWords} from '../i18n'
import {NotYet} from '../lists/KindList'
import {Kinds} from '../lists/ListPages'
import s from '../lists/Lists.module.css'
import back from '../lists/ObjectPage.module.css'
import {EmptyState, Refused} from '../overview/Empty'
import {IconPush, Push} from '../parts/Push'
import {customHref} from '../shell/nav'
import {SpacePage} from '../shell/SpacePage'
import {roomy, useScreen} from '../lib/size'
import {optionalOf, skeletonOf} from './skeleton'

/**
 * So many kinds are counted at once: k3nest answers forty requests of a session at a time, and the lists need some of them
 */
const AT_ONCE: number = 4

type Counts = Record<string, number | Reason>

/**
 * The kinds that somebody has added to the cluster and whose objects belong to a namespace, and how many of each are in this one
 */
function useCustoms(namespace: string): { kinds?: Kind[], counts: Counts, reason?: Reason } {
    const [kinds, setKinds] = useState<Kind[]>()
    const [reason, setReason] = useState<Reason>()
    const [counts, setCounts] = useState<Counts>({})
    useEffect(() => {
        let wanted: boolean = true
        setCounts({})
        const ask = async (): Promise<void> => {
            const all: Kind[] = (await orders().kinds()).filter((kind: Kind) => kind.namespaced && isCustom(kind)).sort((one: Kind, other: Kind) => one.group.localeCompare(other.group) || one.kind.localeCompare(other.kind))
            if (!wanted) return
            setKinds(all)
            const left: Kind[] = [...all]
            await Promise.all(Array.from({length: AT_ONCE}, async () => {
                for (let kind: Kind | undefined = left.shift(); kind && wanted; kind = left.shift()) {
                    const key: string = keyOfKind(kind)
                    const found: number | Reason = await orders().count(pathOfKind(kind, namespace)).catch(reasonOf)
                    if (wanted) setCounts((before: Counts) => ({...before, [key]: found}))
                }
            }))
        }
        ask().catch((error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [namespace])
    return {kinds, counts, reason}
}

function Overview({namespace}: { namespace: string }) {
    const {t} = useWords()
    const go = useGo()
    const administrator: boolean = useSnapshot(isAdministrator)
    const {kinds, counts, reason} = useCustoms(namespace)
    if (reason) return <Refused reason={reason}/>
    if (!kinds) return <NotYet state={{}}/>
    if (!kinds.length) return <EmptyState icon={Puzzle} title={t.custom.none}><p>{administrator ? t.custom.noneText : t.custom.noneOthers}</p>{administrator ? <Push onPress={() => go('/helm/?part=charts')}>{t.custom.install}</Push> : null}</EmptyState>
    const countOf = (kind: Kind): number | undefined => {
        const found: number | Reason | undefined = counts[keyOfKind(kind)]
        return typeof found === 'number' ? found : undefined
    }
    const part = (title: string, all: Kind[]): ReactNode => all.length ? <><h2 className={s.heading}>{title}</h2><ul className={s.kinds}>{all.map((each: Kind) => <li key={keyOfKind(each)}><Link href={customHref(namespace, keyOfKind(each))}><b>{each.kind}</b><span>{each.group}</span>{countOf(each) ? <i className="num">{countOf(each)}</i> : null}</Link></li>)}</ul></> : null
    const counted: boolean = kinds.every((kind: Kind) => counts[keyOfKind(kind)] !== undefined)
    const used: Kind[] = kinds.filter((kind: Kind) => countOf(kind))
    //That somebody may not see them does not mean there are none
    const refused: Kind[] = kinds.filter((kind: Kind) => typeof counts[keyOfKind(kind)] === 'object')
    return (
        <>
            {counted ? used.length ? null : <p className={s.reading}>{refused.length ? t.custom.nothingSeen : t.custom.nothing}</p> : <p className={s.reading} role="status">{t.lists.reading}</p>}
            {part(t.custom.used, used)}
            {counted ? part(t.custom.others, kinds.filter((kind: Kind) => countOf(kind) === 0)) : null}
            {counted ? part(t.custom.refused, refused) : null}
        </>
    )
}

/**
 * A kind that somebody added has no form: a new one begins as the YAML its definition requires
 */
function NewCustom({kind, namespace, small}: { kind: Kind, namespace: string, small: boolean }) {
    const {t} = useWords()
    const may: boolean = useKindRight(kind, namespace, 'create')
    const reachable: boolean = useReachable('cluster')
    const [busy, setBusy] = useState<boolean>(false)
    const open = async (): Promise<void> => {
        setBusy(true)
        //Who may not read the definition begins with an empty one
        const definition: KubeObject | undefined = await orders().read(pathOfKind(KINDS.definitions, undefined, `${kind.resource}.${kind.group}`)).catch(() => undefined)
        setBusy(false)
        const others: string[] = optionalOf(kind, definition)
        creating.set({what: 'yaml', namespace, text: `${skeletonOf(kind, definition)}${others.length ? `${t.custom.optional(others.join(', ')).split('\n').map((line: string) => `# ${line}`).join('\n')}\n` : ''}`})
    }
    if (!may) return null
    return small ? <IconPush icon={Plus} size={20} label={t.custom.create(kind.kind)} isDisabled={!reachable || busy} onPress={() => void open()}/> : <Push look="main" icon={Plus} isPending={busy} isDisabled={!reachable} onPress={() => void open()}>{t.custom.create(kind.kind)}</Push>
}

/**
 * The resources of operators and of others who have added kinds to the cluster, as far as they are in a namespace
 */
export function CustomPage() {
    const {t} = useWords()
    const small: boolean = !roomy(useScreen())
    const wanted: string | undefined = useQuery('res')
    const [kinds, setKinds] = useState<Kind[]>()
    const [reason, setReason] = useState<Reason>()
    const read = useCallback(() => void orders().kinds().then(setKinds, (error: unknown) => setReason(reasonOf(error))), [])
    useEffect(read, [read])
    const kind: Kind | undefined = wanted ? kinds?.find((each: Kind) => keyOfKind(each) === wanted && each.namespaced) : undefined
    return (
        <SpacePage name={kind?.kind ?? t.place.customs} back={wanted ? (namespace: string) => <Link href={customHref(namespace)} className={cx('ctl', back.back)}><ChevronLeft size={18} aria-hidden/>{t.place.customs}</Link> : undefined}
            actions={kind && ((namespace: string) => <NewCustom kind={kind} namespace={namespace} small={small}/>)}>
            {(namespace: string) => (
                <div className={s.page}>
                    {!wanted ? <><h2 className="only-read">{t.place.customs}</h2><Overview namespace={namespace}/></>
                        : kind ? <><h2 className={s.heading}>{kind.kind} <code>{kind.group}/{kind.version}</code></h2><Kinds kinds={[kind]} namespace={namespace}/></>
                            : reason ? <Refused reason={reason}/> : <NotYet state={kinds ? {reason: {code: 'K8S_NotFound', params: {name: wanted}}} : {}}/>}
                </div>
            )}
        </SpacePage>
    )
}

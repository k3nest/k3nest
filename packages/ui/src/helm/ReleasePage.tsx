'use client'

import {lazy, Suspense, useMemo, useState} from 'react'
import {ArrowUpFromLine, ChevronLeft, Eye, Trash2, Undo2} from 'lucide-react'
import type {Reason} from 'shared'
import {isPending, lastGood, type HelmReleaseDetail, type HelmRevision, type HelmRun} from 'shared/helm'
import type {Kind} from '../data/kinds'
import {keyOfKind} from '../data/kinds'
import {isAdministrator} from '../create/where'
import {orders, useReachable, useSnapshot} from '../data/store'
import {useWords, type Words} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {Link, useGo} from '../lib/Link'
import {NotYet} from '../lists/KindList'
import {Refused} from '../overview/Empty'
import {Age} from '../parts/Age'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {MiddleText} from '../parts/MiddleText'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Tabs, type TabView} from '../parts/Tabs'
import {tell} from '../shell/notice'
import {objectHref, overviewHref} from '../shell/nav'
import {Page} from '../shell/Page'
import {afterRuns, helmOf, markOf, runOf, useAsked, useKeptByK3s, useRuns, type Asked} from './asking'
import {resourcesIn, type Resource} from './manifest'
import {upgradeHref, type HelmTarget} from './model'
import {RunWindow} from './RunWindow'
import o from '../lists/ObjectPage.module.css'
import s from './Helm.module.css'

const ReadOnly = lazy(() => import('./ReadOnly'))

/**
 * For how long a person is expected to wait, in minutes. Charts with hooks take their time
 */
const TIMEOUT: number = 10

/**
 * What somebody has typed for a release, or what became of it: only when somebody asks, as it may hold passwords, and k3nest writes
 * down who does
 */
function Shown({target, what, revision}: { target: HelmTarget, what: 'values' | 'manifest', revision: number }) {
    const words: Words = useWords()
    const {t} = words
    const [wanted, setWanted] = useState<boolean>(false)
    const text: Asked<string> = useAsked(wanted ? `${what} ${target.namespace}/${target.release} ${revision}` : undefined, (signal: AbortSignal) => helmOf().about(what, target, revision, signal))
    const resources: Resource[] = useMemo(() => what === 'manifest' && text.value ? resourcesIn(text.value) : [], [what, text.value])
    const kinds: Asked<Kind[]> = useAsked(resources.length ? 'kinds' : undefined, () => orders().kinds())
    const hrefOf = ({apiVersion, kind, name, namespace}: Resource): string | undefined => {
        const found: Kind | undefined = kinds.value?.find((each: Kind) => each.kind === kind && [each.group, each.version].filter(Boolean).join('/') === apiVersion)
        return found && objectHref(keyOfKind(found), found.namespaced ? namespace ?? target.namespace : undefined, name)
    }
    if (!text.value && text.value !== '') {
        return (
            <section className={o.box}>
                <p className={s.text}>{t.helm.shownNote}</p>
                {text.reason ? <p className={s.bad} role="alert">{words.reasons.text(text.reason, words)}</p> : null}
                <div><Push icon={Eye} isPending={text.busy} onPress={() => wanted ? text.again() : setWanted(true)}>{t.helm.show[what]}</Push></div>
            </section>
        )
    }
    if (!text.value) return <section className={o.box}><p className={s.text}>{t.helm.noValues}</p></section>
    return (
        <>
            {resources.length ? (
                <section className={o.box}>
                    <h2>{t.helm.resources(resources.length)}</h2>
                    <ul className={s.resources}>{resources.map((one: Resource) => {
                        const href: string | undefined = hrefOf(one)
                        return <li key={`${one.apiVersion}/${one.kind}/${one.namespace}/${one.name}`}><span>{one.kind}</span>{href ? <Link href={href}>{one.name}</Link> : <code>{one.name}</code>}{one.namespace && one.namespace !== target.namespace ? <small>{one.namespace}</small> : null}</li>
                    })}</ul>
                </section>
            ) : null}
            <div className={s.frame}><Suspense fallback={null}><ReadOnly text={text.value} label={t.helm.show[what]}/></Suspense></div>
        </>
    )
}

function Detail({target, detail, run, again}: { target: HelmTarget, detail: HelmReleaseDetail, run: HelmRun | undefined, again: () => void }) {
    const {t, format} = useWords()
    const go = useGo()
    const {release, history, notes} = detail
    const tab: string = useQuery('tab') ?? 'about'
    const reachable: boolean = useReachable('cluster')
    const kept: boolean = useKeptByK3s().has(`${target.namespace}/${target.release}`)
    const [asking, setAsking] = useState<{ what: 'rollback', to: HelmRevision } | { what: 'uninstall' }>()
    const [typed, setTyped] = useState<string>('')
    const [doing, setDoing] = useState<{ what: 'rollback', to: number } | { what: 'uninstall' }>()
    const broken: boolean = !run && isPending(release)
    const good: HelmRevision | undefined = broken || release.status === 'failed' ? lastGood(history) : undefined
    const off: boolean = !reachable || !!run || kept
    const ask = (next: NonNullable<typeof asking>): void => {
        setTyped('')
        setAsking(next)
    }
    const tabs: TabView[] = [
        {id: 'about', text: t.object.about, body: (
            <div className={s.parts}>
                <section className={o.box}>
                    <h2>{t.object.about}</h2>
                    <dl className={o.facts}>
                        <dt>{t.helm.chart}</dt><dd>{release.chart} <code>{release.version}</code></dd>
                        {release.appVersion ? <><dt>{t.helm.appVersion}</dt><dd><code>{release.appVersion}</code></dd></> : null}
                        <dt>{t.editor.namespace}</dt><dd><Link href={overviewHref(release.namespace)}>{release.namespace}</Link></dd>
                        <dt>{t.helm.revision}</dt><dd>{release.revision}</dd>
                        <dt>{t.helm.updatedAt}</dt><dd><Age at={release.updated} form="ago"/> <span>{format.moment(release.updated)}</span></dd>
                    </dl>
                </section>
                {notes?.trim() ? <section className={o.box}><h2>{t.helm.notes}</h2><pre className={s.readme}>{notes.trim()}</pre></section> : null}
            </div>
        )},
        {id: 'history', text: t.helm.history, body: (
            <section className={o.box}>
                <ol className={s.history}>{history.map((one: HelmRevision, i: number) => (
                    <li key={one.revision}>
                        <StatusMark mark={markOf(one, i === 0 && !!run)} size={15} silent/>
                        <div><p><b className="num">{t.helm.revisionOf(one.revision)}</b> <span>{t.helm.status[one.status]}</span> <code>{one.version}</code></p><p className={s.text}><Age at={one.updated} form="ago"/>{one.description ? ` · ${one.description}` : ''}</p></div>
                        {i && (one.status === 'superseded' || one.status === 'deployed') ? <Push small look="quiet" icon={Undo2} isDisabled={off} onPress={() => ask({what: 'rollback', to: one})}>{t.helm.rollback}</Push> : null}
                    </li>
                ))}</ol>
            </section>
        )},
        {id: 'values', text: t.helm.values, body: <Shown key={release.revision} target={target} what="values" revision={release.revision}/>},
        {id: 'resources', text: t.helm.resourcesTab, body: <Shown key={release.revision} target={target} what="manifest" revision={release.revision}/>}
    ]
    return (
        <Page back={<Link href="/helm/" className={o.back}><ChevronLeft size={18} aria-hidden/>{t.place.helm}</Link>} name={release.name} title={null} actions={kept ? null : (
            <>
                <Push icon={Trash2} look="bad" isDisabled={off} onPress={() => ask({what: 'uninstall'})}>{t.helm.uninstall}</Push>
                <Push icon={ArrowUpFromLine} look="main" isDisabled={off || broken} onPress={() => go(upgradeHref(target))}>{t.helm.upgrade}</Push>
            </>
        )}>
            <div className={o.page}>
                <header className={o.head}>
                    <span className={o.name}><StatusMark mark={markOf(release, !!run)} size={22}/><h1><MiddleText text={release.name}/></h1></span>
                    <span className={o.kind}>{run ? t.helm.act[run.act] : t.helm.status[release.status]}<span>{release.chart} {release.version}</span></span>
                </header>
                {kept ? <p className={s.note}>{t.helm.ofK3sText}</p> : null}
                {run ? <p className={s.note} role="status">{t.helm.going}</p> : null}
                {broken || release.status === 'failed' ? (
                    <div className={s.failed}>
                        <StatusMark mark={broken ? 'warning' : 'failed'} size={17} silent/>
                        <div>
                            <p>{broken ? t.helm.broken : t.helm.failedLast}</p>
                            {history[0].description && !broken ? <pre>{history[0].description}</pre> : null}
                            {kept ? null : <div className={s.ways}>{good ? <Push small icon={Undo2} isDisabled={off} onPress={() => ask({what: 'rollback', to: good})}>{t.helm.rollbackTo(good.revision)}</Push> : null}{broken && !good ? <Push small icon={Trash2} isDisabled={off} onPress={() => ask({what: 'uninstall'})}>{t.helm.uninstall}</Push> : null}</div>}
                        </div>
                    </div>
                ) : null}
                <Tabs label={release.name} open={tabs.some(({id}: TabView) => id === tab) ? tab : 'about'} onOpen={(id: string) => setQuery({tab: id === 'about' ? undefined : id})} tabs={tabs}/>
            </div>
            {asking ? (
                <Window open alert onClose={() => setAsking(undefined)} title={asking.what === 'uninstall' ? t.helm.uninstallOf(release.name) : t.helm.rollbackOf(release.name, asking.to.revision)} width={500} foot={<div className={s.foot}><Push onPress={() => setAsking(undefined)}>{t.action.cancel}</Push><Push look={asking.what === 'uninstall' ? 'danger' : 'main'} isDisabled={asking.what === 'uninstall' && typed.trim() !== release.name} onPress={() => {
                    setDoing(asking.what === 'uninstall' ? asking : {what: 'rollback', to: asking.to.revision})
                    setAsking(undefined)
                }}>{asking.what === 'uninstall' ? t.helm.uninstall : t.helm.rollback}</Push></div>}>
                    <div className={s.form}>
                        <p className={s.text}>{asking.what === 'uninstall' ? t.helm.uninstallText : t.helm.rollbackText(asking.to.version)}</p>
                        {asking.what === 'uninstall' ? <Field label={t.change.removeType(release.name)} code autoFocus autoComplete="off" value={typed} onChange={setTyped}/> : null}
                    </div>
                </Window>
            ) : null}
            {doing ? <RunWindow title={doing.what === 'uninstall' ? t.helm.uninstallOf(release.name) : t.helm.rollbackOf(release.name, doing.to)} begin={(force: boolean) => doing.what === 'uninstall' ? helmOf().uninstall(target, TIMEOUT) : helmOf().rollback(target, doing.to, TIMEOUT, force)} onClose={() => {
                setDoing(undefined)
                again()
            }} onDone={() => {
                setDoing(undefined)
                if (doing.what === 'uninstall') {
                    tell(t.helm.uninstalled(release.name))
                    go('/helm/')
                } else {
                    tell(t.helm.rolledBack(release.name, doing.to))
                    again()
                }
            }}/> : null}
        </Page>
    )
}

/**
 * One release: how it stands, its history, what was typed for it and what it made
 */
export function ReleasePage() {
    const {t} = useWords()
    const may: boolean = useSnapshot(isAdministrator)
    const target: HelmTarget = {release: useQuery('name') ?? '', namespace: useQuery('ns') ?? ''}
    const runs: Asked<HelmRun[]> = useRuns()
    const run: HelmRun | undefined = runOf(runs.value, {name: target.release, namespace: target.namespace})
    const after: string | undefined = afterRuns(runs)
    const asked: Asked<HelmReleaseDetail> = useAsked(may && target.release && after !== undefined ? `${target.namespace}/${target.release} ${after}` : undefined, (signal: AbortSignal) => helmOf().release(target, signal), 20_000)
    //The one from before stays until the next one is here
    const [known, setKnown] = useState<{ of: string, detail: HelmReleaseDetail }>()
    const of: string = `${target.namespace}/${target.release}`
    if (asked.value && asked.value !== known?.detail) setKnown({of, detail: asked.value})
    const reason: Reason | undefined = may ? asked.reason : {code: 'E_FORBIDDEN'}
    if (known?.of === of && reason?.code !== 'E_HELM_UNKNOWN') return <Detail key={of} target={target} detail={known.detail} run={run} again={asked.again}/>
    return <Page back={<Link href="/helm/" className={o.back}><ChevronLeft size={18} aria-hidden/>{t.place.helm}</Link>} name={target.release || t.place.helm} title={null}><div className={s.page}>{reason ? <Refused reason={reason}/> : <NotYet state={{}}/>}</div></Page>
}

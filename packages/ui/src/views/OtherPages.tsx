'use client'

import {Link} from '../lib/Link'
import {ChevronRight, KeyRound, SearchX} from 'lucide-react'
import {Switch} from 'react-aria-components/Switch'
import {languageOf, setLook, useLook, type Language, type Theme} from '../lib/look'
import {useNamespaceName} from '../lib/address'
import {useWords} from '../i18n'
import {BrandMark} from '../shell/Brand'
import {Finder} from '../shell/CommandPalette'
import {NamespacePicker} from '../shell/NamespacePicker'
import {CLUSTER, hrefOf, type Place} from '../shell/nav'
import {Page} from '../shell/Page'
import {Choice} from '../parts/Choice'
import {Soon} from '../parts/Soon'
import {EmptyState} from '../overview/Empty'
import s from './OtherPages.module.css'

/**
 * An address that leads nowhere
 */
export function NotFoundPage() {
    const {t} = useWords()
    return <Page name={t.pages.gone}><EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p><Link className={s.way} href="/overview/">{t.place.overview}</Link></EmptyState></Page>
}

/**
 * A page of the navigation that is not built yet
 */
export function AccessPage() {
    const {t} = useWords()
    return <Page name={t.place.access}><Soon icon={KeyRound} title={t.place.access} text={t.pages.access}/></Page>
}

/**
 * The kinds of things in the cluster, where the navigation has no room for them
 */
export function ResourcesPage() {
    const {t} = useWords()
    const namespace: string | undefined = useNamespaceName()
    return (
        <Page name={t.place.resources}>
            <div className={s.page}>
                <p className={s.scope}><NamespacePicker form="side"/></p>
                <ul className={s.list}>
                    {CLUSTER.slice(1).map((place: Place) => (
                        <li key={place.name}><Link href={hrefOf(place, namespace)}><place.icon size={20} strokeWidth={1.6} aria-hidden/><span>{t.place[place.name]}</span><ChevronRight size={16} aria-hidden/></Link></li>
                    ))}
                </ul>
            </div>
        </Page>
    )
}

export function SearchPage() {
    const {t} = useWords()
    return <Page name={t.place.search}><div className={s.search}><Finder onDone={() => undefined}/></div></Page>
}

function Toggle({title, note, on, onChange}: { title: string, note: string, on: boolean, onChange: (on: boolean) => void }) {
    return (
        <Switch className={s.row} isSelected={on} onChange={onChange}>
            <span><b>{title}</b><small>{note}</small></span>
            <span className={s.switch} aria-hidden><i/></span>
        </Switch>
    )
}

const LICENCES: readonly [string, string, string][] = [
    ['React', 'MIT', 'react.txt'], ['Next.js', 'MIT', 'next.txt'], ['React Aria Components', 'Apache-2.0', 'react-aria.txt'], ['Lucide', 'ISC', 'lucide.txt'], ['CodeMirror', 'MIT', 'codemirror.txt'], ['Lezer', 'MIT', 'lezer.txt'], ['yaml', 'ISC', 'yaml.txt'], ['JetBrains Mono', 'OFL-1.1', 'jetbrains-mono.txt']
]

/**
 * How it looks, which is here already; and who may do what, which is not
 */
export function SettingsPage() {
    const {t} = useWords()
    const look = useLook()
    const later: [string, string][] = [[t.settings.users, t.settings.usersNote], [t.settings.certificate, t.settings.certificateNote], [t.settings.tailnet, t.settings.tailnetNote]]
    return (
        <Page name={t.place.settings}>
            <div className={s.page}>
                <h2>{t.settings.look}</h2>
                <div className={s.list}>
                    <div className={s.row}><b>{t.settings.theme}</b><Choice<Theme> label={t.settings.theme} value={look.theme} onChange={(theme: Theme) => setLook({theme})} options={[{id: 'system', text: t.settings.system}, {id: 'light', text: t.settings.light}, {id: 'dark', text: t.settings.dark}]}/></div>
                    <div className={s.row}><b>{t.settings.language}</b><Choice<Language> label={t.settings.language} value={languageOf(look)} onChange={(language: Language) => setLook({language})} options={[{id: 'zh', text: '中文'}, {id: 'en', text: 'English'}]}/></div>
                    <Toggle title={t.settings.transparency} note={t.settings.transparencyNote} on={look.transparency} onChange={(transparency: boolean) => setLook({transparency})}/>
                    <Toggle title={t.settings.keys} note={t.settings.keysNote} on={look.keys} onChange={(keys: boolean) => setLook({keys})}/>
                </div>
                <h2>{t.later.actions}</h2>
                <div className={s.list} data-later>
                    {later.map(([title, note]: [string, string]) => <div key={title} className={s.row}><span><b>{title}</b><small>{note}</small></span><em>{t.pages.soon}</em></div>)}
                </div>
                <h2 id="about">{t.settings.about}</h2>
                <div className={s.list}>
                    <div className={s.row}><span className={s.brand}><BrandMark size={34}/><span><b>k3nest</b><small>{t.settings.logo}</small></span></span></div>
                </div>
                <h2>{t.settings.licences}</h2>
                <ul className={s.list}>{LICENCES.map(([name, kind, file]: [string, string, string]) => <li key={name}><a href={`/licences/${file}`} target="_blank"><span>{name}</span><code>{kind}</code><ChevronRight size={16} aria-hidden/></a></li>)}</ul>
            </div>
        </Page>
    )
}

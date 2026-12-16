'use client'

import {useEffect, useState} from 'react'
import {cx} from '../lib/cx'
import {Link} from '../lib/Link'
import {ChevronLeft, ChevronRight, Scale, SearchX} from 'lucide-react'
import {Switch} from 'react-aria-components/Switch'
import {languageOf, setLook, useLook, type Language, type Theme} from '../lib/look'
import {useNamespaceName} from '../lib/address'
import {useWords} from '../i18n'
import {BrandMark} from '../shell/Brand'
import {Finder} from '../shell/CommandPalette'
import {NamespacePicker} from '../shell/NamespacePicker'
import {hrefOf, SPACE, type Place} from '../shell/nav'
import {Page} from '../shell/Page'
import {Choice} from '../parts/Choice'
import {EmptyState} from '../overview/Empty'
import {BrandSettings} from '../settings/BrandSettings'
import {K3sDownloads} from '../settings/K3sDownloads'
import s from './OtherPages.module.css'

/**
 * An address that leads nowhere
 */
export function NotFoundPage() {
    const {t} = useWords()
    return <Page name={t.pages.gone}><EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p><Link className={s.way} href="/overview/">{t.place.overview}</Link></EmptyState></Page>
}

/**
 * The lists of a namespace, where the navigation has no room for them
 */
export function ResourcesPage() {
    const {t} = useWords()
    const namespace: string | undefined = useNamespaceName()
    return (
        <Page name={t.place.resources}>
            <div className={s.page}>
                <p className={s.scope}><NamespacePicker form="side"/></p>
                <ul className={s.list}>
                    {SPACE.slice(1).map((place: Place) => (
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

/**
 * How it looks, and what is in it
 */
export function SettingsPage() {
    const {t} = useWords()
    const look = useLook()
    return (
        <Page name={t.place.settings}>
            <div className={s.page}><div className={s.groups}>
                <section>
                    <h2>{t.settings.look}</h2>
                    <div className={s.list}>
                        <div className={s.row}><b>{t.settings.theme}</b><Choice<Theme> label={t.settings.theme} value={look.theme} onChange={(theme: Theme) => setLook({theme})} options={[{id: 'system', text: t.settings.system}, {id: 'light', text: t.settings.light}, {id: 'dark', text: t.settings.dark}]}/></div>
                        <div className={s.row}><b>{t.settings.language}</b><Choice<Language> label={t.settings.language} value={languageOf(look)} onChange={(language: Language) => setLook({language})} options={[{id: 'zh', text: '中文'}, {id: 'en', text: 'English'}]}/></div>
                        <Toggle title={t.settings.transparency} note={t.settings.transparencyNote} on={look.transparency} onChange={(transparency: boolean) => setLook({transparency})}/>
                        <Toggle title={t.settings.keys} note={t.settings.keysNote} on={look.keys} onChange={(keys: boolean) => setLook({keys})}/>
                    </div>
                </section>
                <BrandSettings/>
                <K3sDownloads/>
                <section>
                    <h2 id="about">{t.settings.about}</h2>
                    <div className={s.list}>
                        <div className={s.row}><span className={s.brand}><BrandMark size={34}/><span><b>k3nest</b><small>{t.settings.aboutText}</small></span></span></div>
                    </div>
                    <ul className={s.list}><li><Link href="/licences/"><Scale size={20} strokeWidth={1.6} aria-hidden/><span>{t.settings.licences}</span><ChevronRight size={16} aria-hidden/></Link></li></ul>
                </section>
            </div></div>
        </Page>
    )
}

interface Licences {
    main: string[]
    packages: { name: string, version: string, licence: string, file: string }[]
    system: { name: string, licence: string, downloaded?: true }[]
}

/**
 * Everything k3nest is made of, with its licence: collected from what is installed when the pages are built
 */
export function LicencesPage() {
    const {t} = useWords()
    const [all, setAll] = useState<Licences | null>()
    useEffect(() => {
        fetch('/licence-texts/index.json').then(async (response: Response) => setAll(response.ok ? await response.json() as Licences : null), () => setAll(null))
    }, [])
    const row = ({name, version, licence, file}: Licences['packages'][number]) => <li key={`${name}@${version}`}><a href={`/licence-texts/${file}`} target="_blank" rel="noreferrer"><span>{name} <small>{version}</small></span><code>{licence}</code><ChevronRight size={16} aria-hidden/></a></li>
    const main = all?.main.flatMap((name: string) => all.packages.filter((each) => each.name === name).slice(0, 1)) ?? []
    return (
        <Page name={t.settings.licences} back={<Link href="/settings/" className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{t.place.settings}</Link>}>
            <div className={s.page}>
                {all === null ? <p>{t.settings.licencesLost}</p> : all ? (
                    <div className={s.parts}>
                        <section>
                            <h2>{t.settings.licencesMain}</h2>
                            <ul className={s.list}>{main.map(row)}</ul>
                            <h2>{t.settings.licencesSystem}</h2>
                            <ul className={s.list}>{all.system.map(({name, licence, downloaded}) => <li key={name} className={s.row}><span><b>{name}</b>{downloaded ? <small>{t.settings.licencesDownloaded}</small> : null}</span><code>{licence || t.settings.licencesVarious}</code></li>)}</ul>
                            <p className={s.under}>{t.settings.licencesSystemNote}</p>
                        </section>
                        <section>
                            <h2>{t.settings.licencesAll} <small>{t.settings.licencesCount(all.packages.length)}</small></h2>
                            <ul className={cx(s.list, s.many)}>{all.packages.map(row)}</ul>
                        </section>
                    </div>
                ) : null}
            </div>
        </Page>
    )
}

'use client'

import {lazy, Suspense, useEffect, useState, type ReactNode} from 'react'
import {usePathname} from 'next/navigation'
import {I18nProvider} from 'react-aria-components/I18nProvider'
import {asked} from '../change/asked'
import {removing} from '../change/removing'
import {creating} from '../create/creating'
import {keeping} from '../keep/keeping'
import {useNoCluster, useSnapshot} from '../data/store'
import type {Snapshot} from '../data/model'
import {useScreen} from '../lib/size'
import {useWords} from '../i18n'
import {NoCluster} from '../overview/Empty'
import {Capsule} from './Capsule'
import {CommandPalette} from './CommandPalette'
import {Keys} from './Keys'
import {Sidebar, SideRail, TabBar} from './Navigation'
import {NavigationHidden} from './Page'
import {Safe} from '../parts/Safe'
import s from './Shell.module.css'

/**
 * Loaded when somebody wants to change something for the first time
 */
const ChangeWindow = lazy(() => import('../change/ChangeWindow'))
const RemovingWindow = lazy(() => import('../change/RemoveObjects'))
const CreateWindow = lazy(() => import('../create/CreateWindow'))
const KeepWindow = lazy(() => import('../keep/KeepWindow'))

const stateOf = (snapshot: Snapshot): string => snapshot.link.state
const HIDDEN: string = 'k3nest.sidebar'
/**
 * Pages where data scrolls below the bars: nothing there is drawn through glass
 */
const DENSE: ReadonlySet<string> = new Set(['/workloads/', '/pods/', '/events/'])

/**
 * What stands around every page
 */
export function Shell({children}: { children: ReactNode }) {
    const {t, language} = useWords()
    const {size, short} = useScreen()
    const path: string = usePathname()
    const changing: boolean = !!asked.use()
    const removes: boolean = !!removing.use()
    const making: boolean = !!creating.use()
    const keeps: boolean = !!keeping.use()
    const link: string = useSnapshot(stateOf)
    const [hidden, setHidden] = useState<boolean>(() => localStorage.getItem(HIDDEN) === 'hidden')
    const form: 'side' | 'rail' | 'tabs' = short || size === 'medium' ? 'rail' : size === 'compact' ? 'tabs' : 'side'
    const away: boolean = form === 'side' && hidden
    const hide = (next: boolean): void => {
        setHidden(next)
        localStorage.setItem(HIDDEN, next ? 'hidden' : '')
    }
    const below: boolean = path === '/nodes/' || path === '/node/' || path === '/activity/' || path === '/settings/' || path === '/licences/'
    //The half that has no data of its own any more is frozen: without a browser connection everything, without the API only
    //what the cluster says
    const frozen: boolean = link === 'api' && !below
    const none: boolean = useNoCluster()
    useEffect(() => {
        document.documentElement.dataset.nav = away ? 'none' : form
    }, [form, away])
    //A window that is a terminal and nothing else
    if (path === '/terminal/') return <I18nProvider locale={language === 'zh' ? 'zh-CN' : 'en-GB'}><Safe>{children}</Safe></I18nProvider>
    return (
        <I18nProvider locale={language === 'zh' ? 'zh-CN' : 'en-GB'}>
            <a href="#main" className={s.skip}>{t.shell.skip}</a>
            <div className={s.shell} data-form={away ? 'none' : form} data-frozen={link === 'browser' ? link : undefined}>
                {form === 'side' ? away ? null : <Sidebar onHide={() => hide(true)}/> : form === 'rail' ? <SideRail short={short}/> : null}
                <div className={s.content} data-frozen={frozen ? link : undefined}>
                    <NavigationHidden value={away ? () => hide(false) : undefined}>{none && !below && path !== '/' ? <NoCluster/> : children}</NavigationHidden>
                </div>
                {short ? null : <Capsule form={form === 'tabs' ? 'bar' : form === 'rail' ? 'middle' : 'corner'} solid={DENSE.has(path)}/>}
                {form === 'tabs' ? <TabBar solid={DENSE.has(path)}/> : null}
            </div>
            <CommandPalette/>
            <Keys/>
            {changing ? <Safe><Suspense><ChangeWindow/></Suspense></Safe> : null}
            {removes ? <Safe><Suspense><RemovingWindow/></Suspense></Safe> : null}
            {making ? <Safe><Suspense><CreateWindow/></Suspense></Safe> : null}
            {keeps ? <Safe><Suspense><KeepWindow/></Suspense></Safe> : null}
        </I18nProvider>
    )
}

/**
 * The prepared page: the shape of the shell, without a word. It is drawn before any script runs
 */
export function Shape() {
    return <div className={s.shape} aria-hidden><i/><b/></div>
}

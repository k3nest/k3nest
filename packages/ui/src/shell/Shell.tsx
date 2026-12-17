'use client'

import {lazy, Suspense, useEffect, useState, type ReactNode} from 'react'
import {usePathname} from 'next/navigation'
import {I18nProvider} from 'react-aria-components/I18nProvider'
import {asked} from '../change/asked'
import {removing} from '../change/removing'
import {uninstalling} from '../network/uninstalling'
import {creating} from '../create/creating'
import {keeping} from '../keep/keeping'
import {useNoCluster, useSnapshot} from '../data/store'
import type {Snapshot} from '../data/model'
import {FOLDED} from '../lib/lookScript'
import {useScreen} from '../lib/size'
import {useWords} from '../i18n'
import {NoCluster} from '../overview/Empty'
import {Capsule} from './Capsule'
import {CommandPalette} from './CommandPalette'
import {Keys} from './Keys'
import {Sidebar, SideRail, TabBar} from './Navigation'
import {Safe} from '../parts/Safe'
import s from './Shell.module.css'

/**
 * Loaded when somebody wants to change something for the first time
 */
const ChangeWindow = lazy(() => import('../change/ChangeWindow'))
const RemovingWindow = lazy(() => import('../change/RemoveObjects'))
const UninstallingWindow = lazy(() => import('../network/UninstallWindow'))
const CreateWindow = lazy(() => import('../create/CreateWindow'))
const KeepWindow = lazy(() => import('../keep/KeepWindow'))

const stateOf = (snapshot: Snapshot): string => snapshot.link.state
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
    const uninstalls: boolean = !!uninstalling.use()
    const making: boolean = !!creating.use()
    const keeps: boolean = !!keeping.use()
    const link: string = useSnapshot(stateOf)
    const [folded, setFolded] = useState<boolean>(() => localStorage.getItem(FOLDED) === 'folded')
    const form: 'side' | 'rail' | 'tabs' = short || size === 'medium' ? 'rail' : size === 'compact' ? 'tabs' : 'side'
    const shape: 'folded' | typeof form = form === 'side' && folded ? 'folded' : form
    const fold = (next: boolean): void => {
        setFolded(next)
        localStorage.setItem(FOLDED, next ? 'folded' : '')
    }
    const below: boolean = ['/nodes/', '/node/', '/activity/', '/users/', '/settings/', '/licences/'].includes(path)
    //The half that has no data of its own any more is frozen: without a browser connection everything, without the API only
    //what the cluster says
    const frozen: boolean = link === 'api' && !below
    const none: boolean = useNoCluster()
    useEffect(() => {
        document.documentElement.dataset.nav = shape
    }, [shape])
    //A window that is a terminal and nothing else
    if (path === '/terminal/') return <I18nProvider locale={language === 'zh' ? 'zh-CN' : 'en-GB'}><Safe>{children}</Safe></I18nProvider>
    return (
        <I18nProvider locale={language === 'zh' ? 'zh-CN' : 'en-GB'}>
            <a href="#main" className={s.skip}>{t.shell.skip}</a>
            <div className={s.shell} data-form={shape} data-frozen={link === 'browser' ? link : undefined}>
                {form === 'side' ? <Sidebar folded={folded} onFold={fold}/> : form === 'rail' ? <SideRail short={short}/> : null}
                <div className={s.content} data-frozen={frozen ? link : undefined}>
                    {none && !below && path !== '/' ? <NoCluster/> : children}
                </div>
                {short ? null : <Capsule form={form === 'tabs' ? 'bar' : form === 'rail' ? 'middle' : 'corner'} solid={DENSE.has(path)}/>}
                {form === 'tabs' ? <TabBar solid={DENSE.has(path)}/> : null}
            </div>
            <CommandPalette/>
            <Keys/>
            {changing ? <Safe><Suspense><ChangeWindow/></Suspense></Safe> : null}
            {removes ? <Safe><Suspense><RemovingWindow/></Suspense></Safe> : null}
            {uninstalls ? <Safe><Suspense><UninstallingWindow/></Suspense></Safe> : null}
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

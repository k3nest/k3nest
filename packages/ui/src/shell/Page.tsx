'use client'

import {createContext, useCallback, useContext, useEffect, useState, type ReactNode} from 'react'
import {PanelLeft, Search} from 'lucide-react'
import type {Brand} from 'shared/brand'
import {brand} from '../lib/brand'
import {useScreen} from '../lib/size'
import {useWords} from '../i18n'
import {IconPush} from '../parts/Push'
import {Safe} from '../parts/Safe'
import {Account} from './Account'
import {openPalette} from './CommandPalette'
import {Links, LinkBanner, Notices} from './LinkState'
import s from './Shell.module.css'

const nameOf = ({name}: Brand): string => name

/**
 * Shows the navigation again when the person has put it away
 */
export const NavigationHidden = createContext<(() => void) | undefined>(undefined)

/**
 * The bar at the top of a page, the same everywhere: where one is, the search, the state of the connection, and what the
 * page adds. It gets its line only when something has gone below it. name is what the tab of the browser says
 */
export function Page({name, title = name, back, actions, children}: { name: string, title?: ReactNode, back?: ReactNode, actions?: ReactNode, children: ReactNode }) {
    const own: string = brand.use(nameOf)
    useEffect(() => {
        document.title = `${name} · ${own}`
    }, [name, own])
    const {t} = useWords()
    const {size, short} = useScreen()
    const show = useContext(NavigationHidden)
    const [scrolled, setScrolled] = useState<boolean>(false)
    useEffect(() => {
        const listen = (): void => setScrolled(scrollY > 6)
        listen()
        addEventListener('scroll', listen, {passive: true})
        return () => removeEventListener('scroll', listen)
    }, [])
    const measure = useCallback((element: HTMLElement | null) => {
        if (!element) return
        const observer: ResizeObserver = new ResizeObserver(() => document.documentElement.style.setProperty('--bar', `calc(${element.offsetHeight}px + var(--above, 0px))`))
        observer.observe(element)
        return () => observer.disconnect()
    }, [])
    const large: boolean = size === 'compact' && !short
    const wide: boolean = size !== 'compact' && size !== 'medium' && !short
    return (
        <>
            <div className={s.bar} ref={measure} data-scrolled={scrolled || undefined}>
                <LinkBanner/>
                <Notices/>
                <div className={s.tools}>
                    {show ? <IconPush icon={PanelLeft} label={t.shell.show} size={17} onPress={show}/> : null}
                    {back}
                    {title ? <h1 className={s.title} data-large={large || undefined}>{title}</h1> : null}
                    <span className={s.right}>
                        {wide ? (
                            <button type="button" className={s.search} onClick={() => openPalette()} aria-keyshortcuts="Meta+K Control+K">
                                <Search size={15} strokeWidth={1.75} aria-hidden/><span>{t.place.search}</span><kbd>{navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl K'}</kbd>
                            </button>
                        ) : null}
                        <Links/>
                        {actions}
                        {size === 'compact' && !short ? <Account form="bar"/> : null}
                    </span>
                </div>
            </div>
            <main className={s.main} id="main"><Safe key={name}>{children}</Safe></main>
        </>
    )
}

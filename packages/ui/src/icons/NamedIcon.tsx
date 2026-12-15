'use client'

import {useEffect} from 'react'
import type {LucideIcon} from 'lucide-react'
import {store, type Store} from '../lib/store'
import {nameOfIcon} from './names'

type Icons = ReadonlyMap<string, LucideIcon>

const loaded: Store<Icons | undefined> = store<Icons | undefined>(undefined)
let asked: Promise<void> | undefined

/**
 * All icons by their names, once they are here. They are fetched only where one is needed: most pages need none
 */
export function useIcons(needed: boolean = true): Icons | undefined {
    useEffect(() => {
        if (!needed || loaded.get()) return
        //Where it could not be fetched, whoever needs one next asks again
        asked ??= import('./set').then(({icons}) => loaded.set(new Map(Object.entries(icons).map(([component, icon]) => [nameOfIcon(component), icon])))).catch(() => {
            asked = undefined
        })
    }, [needed])
    return loaded.use()
}

/**
 * An icon somebody has chosen. Its place is there before it is, and stays empty for a name that says nothing
 */
export function NamedIcon({name, size, className}: { name: string | undefined, size: number, className?: string }) {
    const Icon: LucideIcon | undefined = useIcons(!!name)?.get(name ?? '')
    return Icon ? <Icon className={className} size={size} strokeWidth={1.6} aria-hidden/> : <i className={className} style={{display: 'inline-block', width: size, height: size}} aria-hidden/>
}

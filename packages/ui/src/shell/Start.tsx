'use client'

import {useEffect, useState, type ComponentType, type ReactNode} from 'react'
import type {Brand} from 'shared/brand'
import {setSource} from '../data/store'
import {brand, drawTab, startBrand} from '../lib/brand'
import {Gate} from '../session/Gate'
import {Shape, Shell} from './Shell'

/**
 * The start of the UI in the browser. The demonstration is a build of its own: what it needs is not in the pages of the
 * product, as the condition is known when they are built
 */
export function Start({children}: { children: ReactNode }) {
    const own: Brand = brand.use()
    useEffect(() => {
        if (process.env.NEXT_PUBLIC_DEMO !== '1') startBrand()
    }, [])
    useEffect(() => drawTab(own), [own])
    return process.env.NEXT_PUBLIC_DEMO === '1' ? <Demonstration>{children}</Demonstration> : <Gate>{children}</Gate>
}

function Demonstration({children}: { children: ReactNode }) {
    const [ready, setReady] = useState<boolean>(false)
    const [Panel, setPanel] = useState<ComponentType>()
    useEffect(() => {
        if (process.env.NEXT_PUBLIC_DEMO !== '1') return
        void import('../demo/source').then(({demo}) => {
            setSource(demo)
            setReady(true)
        })
        void import('../demo/Panel').then((module) => setPanel(() => module.Panel))
    }, [])
    if (!ready) return <Shape/>
    return <><Shell>{children}</Shell>{Panel ? <Panel/> : null}</>
}

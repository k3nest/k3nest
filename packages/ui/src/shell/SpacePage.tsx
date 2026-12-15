'use client'

import type {ReactNode} from 'react'
import {useNamespaceName, useRemember} from '../lib/address'
import {Waiting} from '../overview/Empty'
import {ReadOnly} from '../views/ReadOnly'
import {NamespacePicker} from './NamespacePicker'
import {Page} from './Page'

/**
 * A page about the things of one namespace, which is its title and the way to the same page of another one. Nothing is drawn until
 * it is known which namespace it is
 */
export function SpacePage({name, back, actions, children}: { name: string, back?: (namespace: string) => ReactNode, actions?: (namespace: string) => ReactNode, children: (namespace: string) => ReactNode }) {
    const namespace: string | undefined = useNamespaceName()
    useRemember(namespace)
    if (!namespace) return <Page name={name} title={null}><Waiting/></Page>
    return <Page name={`${name} · ${namespace}`} back={back?.(namespace)} title={<><NamespacePicker form="title"/><ReadOnly namespace={namespace}/></>} actions={actions?.(namespace)}>{children(namespace)}</Page>
}

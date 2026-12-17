'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Check, Copy} from 'lucide-react'
import type {NodeView} from 'shared'
import type {KubeObject} from 'shared/health'
import {ingressPorts, useOutside} from '../api/session'
import {useNodes} from '../data/store'
import {useWords} from '../i18n'
import {copyText} from '../lib/copy'
import type {IngressPorts} from '../lib/entry'
import {Link} from '../lib/Link'
import {IconPush} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {nodeHref} from '../shell/nav'
import {waysTo, type Ways} from './ways'
import s from './Network.module.css'

function Address({address, children}: { address: string, children?: ReactNode }) {
    const {t} = useWords()
    const [copied, setCopied] = useState<boolean>(false)
    return <li className={s.address}><code>{address}</code><span>{children}</span><IconPush icon={copied ? Check : Copy} size={14} label={`${t.object.copy} ${address}`} onPress={() => void copyText(address).then(setCopied)}/></li>
}

/**
 * Where a Service is reached: from outside first, as that is what one comes for
 * @param inside also from within the cluster
 */
export function Addresses({service, inside}: { service: KubeObject, inside?: boolean }) {
    const {t, format} = useWords()
    const nodes: NodeView[] = useNodes()
    const outside: boolean = !!useOutside()
    const {http, https}: IngressPorts = ingressPorts.use()
    const ways: Ways = useMemo(() => waysTo(service, nodes, outside ? undefined : {name: location.hostname, http, https}), [service, nodes, outside, http, https])
    const other: boolean = service.spec?.type === 'ExternalName'
    return (
        <>
            {ways.outside.length || ways.closed.length || ways.waiting ? (
                <div className={s.ways}>
                    <h3>{other ? t.service.leadsTo : t.service.outside}</h3>
                    <ul className={s.rows}>{ways.outside.map(({address, node, host}) => <Address key={`${node}/${address}`} address={address}>{node ? <Link href={nodeHref(node)}>{node}</Link> : host ? t.service.host : null}</Address>)}</ul>
                    {ways.waiting ? <p className={s.warn} role="status"><StatusMark mark="warning" size={15} silent/>{t.network.taken}</p> : null}
                    {ways.closed.length ? <p className={s.faint}>{t.service.closed(format.list(ways.closed))}</p> : null}
                </div>
            ) : null}
            {inside && !other ? <div className={s.ways}><h3>{t.service.inside}</h3><ul className={s.rows}>{ways.inside.map((address: string) => <Address key={address} address={address}/>)}</ul></div> : null}
        </>
    )
}

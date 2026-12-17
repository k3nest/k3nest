'use client'

import {Ban, Database, Layers, ShipWheel, type LucideIcon} from 'lucide-react'
import type {NodeDuty} from 'shared'
import {useWords} from '../i18n'
import s from './Duties.module.css'

const ICONS: Readonly<Record<NodeDuty, LucideIcon>> = {controlPlane: ShipWheel, etcd: Database, workloads: Layers, tainted: Ban}

/**
 * What a node does in the cluster, to be seen at a glance. These are no states: never green, amber or red
 */
export function Duties({duties}: { duties: readonly NodeDuty[] }) {
    const {t} = useWords()
    if (!duties.length) return null
    return (
        <span className={s.duties}>
            {duties.map((duty: NodeDuty) => {
                const Icon: LucideIcon = ICONS[duty]
                return <span key={duty} className={s.duty} data-duty={duty} title={t.nodes.dutyNote[duty]}><Icon size={13} strokeWidth={1.9} aria-hidden/>{t.nodes.duty[duty]}</span>
            })}
        </span>
    )
}

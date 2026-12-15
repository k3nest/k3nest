'use client'

import {Layers, PackageOpen} from 'lucide-react'
import type {NamespaceOverview} from 'shared/health'
import {useCreations} from '../create/NewWorkload'
import {useWords} from '../i18n'
import type {Item} from '../parts/Float'
import {Push} from '../parts/Push'
import {Band} from './Band'
import {EmptyState} from './Empty'
import {editing, LayerEditor, useMayLayer} from './LayerEditor'
import s from './Empty.module.css'

/**
 * A namespace without workloads. Its layers can be arranged before anything stands in them, but they are not drawn: empty ones say
 * nothing
 */
export function EmptyNamespace({overview}: { overview: NamespaceOverview }) {
    const {t} = useWords()
    const may: boolean = useMayLayer(overview.namespace)
    const ways: Item[] = useCreations(overview.namespace).filter(({id}: Item) => id === 'workload' || id === 'yaml')
    return (
        <div className={s.page}>
            <Band attention={overview.attention} namespace={overview.namespace} most={3}/>
            <EmptyState icon={PackageOpen} title={t.empty.title(overview.namespace)}>
                <p>{t.empty.text}</p>
                {ways.length || may ? (
                    <div className={s.ways}>
                        {ways.map(({id, text, icon, act}: Item, i: number) => <Push key={id} look={i ? 'plain' : 'main'} icon={icon} onPress={act}>{text}</Push>)}
                        {may ? <Push icon={Layers} onPress={() => editing.set(true)}>{t.layers.title}</Push> : null}
                    </div>
                ) : null}
            </EmptyState>
            <LayerEditor namespace={overview.namespace}/>
        </div>
    )
}

'use client'

import {useState} from 'react'
import {usePathname} from 'next/navigation'
import {Autocomplete} from 'react-aria-components/Autocomplete'
import {Button} from 'react-aria-components/Button'
import {Dialog, DialogTrigger} from 'react-aria-components/Dialog'
import {Header} from 'react-aria-components/Header'
import {Input} from 'react-aria-components/Input'
import {ListBox, ListBoxItem, ListBoxSection} from 'react-aria-components/ListBox'
import {SearchField} from 'react-aria-components/SearchField'
import {Check, ChevronsUpDown, Layers, Search} from 'lucide-react'
import type {ClusterOverview, NamespaceSummary} from 'shared/health'
import {useSnapshot} from '../data/store'
import type {Snapshot} from '../data/model'
import {EVERY, setQuery, useNamespaceName} from '../lib/address'
import {cx} from '../lib/cx'
import {useGo} from '../lib/Link'
import {useScreen} from '../lib/size'
import {useWords} from '../i18n'
import {Pop, Window} from '../parts/Float'
import {StatusMark} from '../parts/StatusMark'
import {CLUSTER, overviewHref, type Place} from './nav'
import s from './NamespacePicker.module.css'

const clusterOf = (snapshot: Snapshot): ClusterOverview | undefined => snapshot.cluster
const ALL: string = '*'

function Choices({onDone}: { onDone: () => void }) {
    const {t} = useWords()
    const go = useGo()
    const path: string = usePathname()
    const cluster: ClusterOverview | undefined = useSnapshot(clusterOf)
    const here: string | undefined = useNamespaceName()
    //A keyboard that comes up would cover half of the list
    const {touch} = useScreen()
    const own: NamespaceSummary[] = cluster?.namespaces.filter((one: NamespaceSummary) => !one.system) ?? []
    const system: NamespaceSummary[] = cluster?.namespaces.filter((one: NamespaceSummary) => one.system) ?? []
    const tick = <Check className={s.tick} size={14} strokeWidth={2.25} role="img" aria-label={t.namespaces.here}/>
    const item = (one: NamespaceSummary) => (
        <ListBoxItem key={one.name} id={one.name} textValue={one.name} className={s.item} data-here={here === one.name || undefined}>
            <StatusMark mark={one.mark} size={13}/>
            <span className={s.label}>{one.name}</span>
            {here === one.name ? tick : null}
            {one.needy ? <span className={s.needy}>{t.overview.needyShort(one.needy)}</span> : null}
            <span className={cx(s.total, 'num')}>{one.total}</span>
        </ListBoxItem>
    )
    return (
        <Autocomplete filter={(text: string, input: string, node) => node.key === ALL && !input || text.toLowerCase().includes(input.toLowerCase())}>
            <SearchField className={s.find} aria-label={t.namespaces.find} autoFocus={!touch}>
                <Search size={15} strokeWidth={1.75} aria-hidden/><Input placeholder={t.namespaces.find}/>
            </SearchField>
            {/* No selection: a list that has one gives a click to it, and never calls onAction */}
            <ListBox aria-label={t.namespaces.title} className={s.list}
                renderEmptyState={() => <p className={s.none}>{t.namespaces.none}</p>}
                onAction={(key) => {
                    onDone()
                    const listed: boolean = CLUSTER.some((place: Place) => place.ofNamespace && place.path === path && path !== '/overview/')
                    if (!listed) return go(overviewHref(key === ALL ? undefined : String(key)))
                    //A list stays the same list, of another namespace
                    setQuery({ns: key === ALL ? EVERY : String(key)})
                }}>
                <ListBoxSection className={s.section}>
                    <ListBoxItem id={ALL} textValue={t.namespaces.all} className={s.item} data-here={!here || undefined}>
                        <Layers size={14} strokeWidth={1.75} aria-hidden/><span className={s.label}>{t.namespaces.all}</span>
                        {here ? null : tick}
                        {cluster ? <span className={cx(s.total, 'num')}>{cluster.total}</span> : null}
                    </ListBoxItem>
                </ListBoxSection>
                {own.length ? <ListBoxSection className={s.section}>{own.map(item)}</ListBoxSection> : null}
                {system.length ? <ListBoxSection className={s.section}><Header className={s.heading}>{t.namespaces.ofSystem}</Header>{system.map(item)}</ListBoxSection> : null}
            </ListBox>
        </Autocomplete>
    )
}

/**
 * The namespace one looks at, and the way to another. The first entry is all of them
 */
export function NamespacePicker({form}: { form: 'title' | 'side' }) {
    const {t} = useWords()
    const {size, short} = useScreen()
    const [open, setOpen] = useState<boolean>(false)
    const name: string = useNamespaceName() ?? t.namespaces.all
    const face = <><span>{name}</span><ChevronsUpDown size={form === 'title' ? 16 : 13} strokeWidth={2} aria-hidden/></>
    const label: string = t.namespaces.picker(name)
    if (size === 'compact' || short) {
        return (
            <>
                <Button className={cx('ctl', s.face)} data-form={form} aria-label={label} onPress={() => setOpen(true)}>{face}</Button>
                <Window open={open} onClose={() => setOpen(false)} title={t.namespaces.title} tall><div className={s.inSheet}><Choices onDone={() => setOpen(false)}/></div></Window>
            </>
        )
    }
    return (
        <DialogTrigger isOpen={open} onOpenChange={setOpen}>
            <Button className={cx('ctl', s.face)} data-form={form} aria-label={label}>{face}</Button>
            <Pop placement="bottom start" className={s.pop}>
                <Dialog aria-label={t.namespaces.title} className={s.dialog}><Choices onDone={() => setOpen(false)}/></Dialog>
            </Pop>
        </DialogTrigger>
    )
}

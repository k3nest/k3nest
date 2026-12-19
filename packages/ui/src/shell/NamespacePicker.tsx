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
import {Check, ChevronsUpDown, Group, Search} from 'lucide-react'
import type {ClusterOverview, NamespaceSummary} from 'shared/health'
import {useSnapshot, useWanted} from '../data/store'
import type {Snapshot} from '../data/model'
import {setQuery, useNamespaceName} from '../lib/address'
import {cx} from '../lib/cx'
import {useGo} from '../lib/Link'
import {useScreen} from '../lib/size'
import {useWords} from '../i18n'
import {Pop, Window} from '../parts/Float'
import {runsIn} from '../overview/cluster'
import {IconPush} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {overviewHref, staysFor} from './nav'
import s from './NamespacePicker.module.css'

const clusterOf = (snapshot: Snapshot): ClusterOverview | undefined => snapshot.cluster

function Choices({onDone}: { onDone: () => void }) {
    const {t} = useWords()
    const go = useGo()
    const path: string = usePathname()
    //What runs beside the workloads is known by the pods only: they are there as long as the list is open
    useWanted('all')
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
            <span className={cx(s.total, 'num')}>{one.total || one.instances !== undefined ? runsIn(one) : null}</span>
        </ListBoxItem>
    )
    return (
        <Autocomplete filter={(text: string, input: string) => text.toLowerCase().includes(input.toLowerCase())}>
            <SearchField className={s.find} aria-label={t.namespaces.find} autoFocus={!touch}>
                <Search size={15} strokeWidth={1.75} aria-hidden/><Input placeholder={t.namespaces.find}/>
            </SearchField>
            {/* No selection: a list that has one gives a click to it, and never calls onAction */}
            <ListBox aria-label={t.namespaces.title} className={s.list}
                renderEmptyState={() => <p className={s.none}>{t.namespaces.none}</p>}
                onAction={(key) => {
                    onDone()
                    //A list stays the same list, of another namespace. The overview is drawn anew
                    if (path === '/overview/' || !staysFor(path, location.search)) return go(overviewHref(String(key)))
                    setQuery({ns: String(key), pick: undefined})
                }}>
                {own.length ? <ListBoxSection className={s.section}>{own.map(item)}</ListBoxSection> : null}
                {system.length ? <ListBoxSection className={s.section}><Header className={s.heading}>{t.namespaces.ofSystem}</Header>{system.map(item)}</ListBoxSection> : null}
            </ListBox>
        </Autocomplete>
    )
}

/**
 * The namespace one is in, and the way to another. There is no page about the things of all of them: one works in one.
 * folded: a picture only, with the name in its tip
 */
export function NamespacePicker({form}: { form: 'title' | 'side' | 'folded' }) {
    const {t} = useWords()
    const {size, short} = useScreen()
    const [open, setOpen] = useState<boolean>(false)
    const here: string | undefined = useNamespaceName()
    const name: string = here ?? t.namespaces.title
    const face = <><span>{name}</span><ChevronsUpDown size={form === 'title' ? 16 : 13} strokeWidth={2} aria-hidden/></>
    const label: string = here ? t.namespaces.picker(here) : t.namespaces.title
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
            {form === 'folded' ? <IconPush icon={Group} label={label} data-form={form}/> : <Button className={cx('ctl', s.face)} data-form={form} aria-label={label}>{face}</Button>}
            <Pop placement={form === 'folded' ? 'right top' : 'bottom start'} offset={form === 'folded' ? 16 : 6} className={s.pop}>
                <Dialog aria-label={t.namespaces.title} className={s.dialog}><Choices onDone={() => setOpen(false)}/></Dialog>
            </Pop>
        </DialogTrigger>
    )
}

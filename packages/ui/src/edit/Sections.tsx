'use client'

import type {ReactNode} from 'react'
import type {Target} from '../change/orders'
import {useWords} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {Tabs, type TabView} from '../parts/Tabs'
import {AdvancedPart} from './AdvancedPart'
import {BasicPart, type Making} from './BasicPart'
import {ContainersPart} from './ContainersPart'
import {templateIn, type Bundle, type Draft} from './model'
import {NetworkPart} from './NetworkPart'
import type {Part, Problems} from './objects'
import {sayer, type PartProps} from './parts'
import {StoragePart} from './StoragePart'

const PARTS: readonly Part[] = ['basic', 'containers', 'storage', 'advanced', 'network']

interface SectionsProps {
    /**
     * The part that is open when the address names none
     */
    first: Part
    target: Target
    bundle: Bundle
    draft: Draft
    change: PartProps['change']
    problems: Problems
    /**
     * Whether the person has tried to save: then everything that is wrong is said
     */
    tried: boolean
    scaled?: boolean
    /**
     * Whether something led to it before
     */
    reached?: boolean
    /**
     * While it is being made: what can be chosen only then
     */
    making?: Making
}

/**
 * The five parts of a workload, the same for one that is made and for one that is edited
 */
export function Sections({first, target, bundle, draft, change, problems, tried, scaled = false, reached, making}: SectionsProps) {
    const {t} = useWords()
    const {namespace, kind, name} = target
    const given: string | undefined = useQuery('part')
    const says = sayer(problems, t.editor.problem, tried)
    const props = (which: Part): PartProps => ({draft, change, namespace, wrong: says(which)})
    const bodies: Record<Part, ReactNode> = {
        basic: <BasicPart {...props('basic')} kind={kind} bundle={bundle} scaled={scaled} making={making}/>,
        containers: <ContainersPart {...props('containers')} workload={name} problems={tried ? problems : Object.fromEntries(Object.entries(problems).filter(([, problem]) => problem !== 'required'))}/>,
        storage: <StoragePart {...props('storage')} workload={{name, kind}} fresh={!!making}/>,
        advanced: <AdvancedPart {...props('advanced')} kind={kind} template={templateIn(bundle.workload, kind)}/>,
        network: <NetworkPart {...props('network')} name={name} bundle={bundle} fresh={!!making}/>
    }
    //Nobody calls what runs by the clock, or once
    const parts: readonly Part[] = (kind === 'CronJob' || kind === 'Job') && !reached ? PARTS.filter((each: Part) => each !== 'network') : PARTS
    const open: Part = parts.find((each: Part) => each === given) ?? first
    const tabs: TabView[] = parts.map((id: Part) => ({id, text: t.editor.parts[id], body: bodies[id], ...tried && Object.keys(problems).some((field: string) => field.startsWith(`${id}|`)) ? {bad: true as const} : {}}))
    return <Tabs label={t.editor.sections} tabs={tabs} open={open} onOpen={(id: string) => setQuery({part: id === first ? undefined : id})}/>
}

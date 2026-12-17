'use client'

import {useEffect, useRef, useState, type ReactNode} from 'react'
import {SelectionIndicator} from 'react-aria-components/SelectionIndicator'
import {Tab, TabList, TabPanel, TabPanels, Tabs as Frame} from 'react-aria-components/Tabs'
import {Safe} from './Safe'
import {StatusMark} from './StatusMark'
import s from './Tabs.module.css'

export interface TabView {
    id: string
    text: string
    body: ReactNode
    /**
     * Once it was open it stays, out of sight, while others are: a terminal ends with its part of the page
     */
    stays?: true
    /**
     * Something in it has to be corrected
     */
    bad?: true
}

/**
 * Parts of one page. The line slides to the one that is open
 */
export function Tabs({label, tabs, open, onOpen}: { label: string, tabs: TabView[], open: string, onOpen: (id: string) => void }) {
    const [visited, setVisited] = useState<ReadonlySet<string>>(new Set([open]))
    if (!visited.has(open)) setVisited(new Set([...visited, open]))
    //One that comes later, as a right was asked for first, is chosen only once it is there: the line would stay where it was
    const all: string = tabs.map(({id}: TabView) => id).join(' ')
    const [there, setThere] = useState<string>(all)
    useEffect(() => {
        //React Aria draws a new tab in a second pass
        const timer = setTimeout(() => setThere(all), 60)
        return () => clearTimeout(timer)
    }, [all])
    const shown: string = there.split(' ').includes(open) ? open : tabs[0].id
    //On a phone not all of them fit: the one that is open has to be in sight
    const list = useRef<HTMLDivElement>(null)
    useEffect(() => {
        const row: HTMLDivElement | null = list.current
        const chosen: HTMLElement | null | undefined = row?.querySelector<HTMLElement>('[aria-selected="true"]')
        if (row && chosen && row.scrollWidth > row.clientWidth) row.scrollTo({left: chosen.offsetLeft - (row.clientWidth - chosen.offsetWidth) / 2, behavior: 'smooth'})
    }, [shown])
    return (
        <Frame className={s.tabs} selectedKey={shown} onSelectionChange={(key) => onOpen(String(key))}>
            <TabList ref={list} aria-label={label} className={s.list}>
                {tabs.map(({id, text, bad}: TabView) => <Tab key={id} id={id} className={s.tab}><span>{text}{bad ? <StatusMark mark="failed" size={12}/> : null}</span><SelectionIndicator className={s.line}/></Tab>)}
            </TabList>
            <TabPanels className={s.panels}>
                {tabs.map(({id, body, stays}: TabView) => <TabPanel key={id} id={id} className={s.panel} shouldForceMount={!!stays && visited.has(id)}><Safe>{body}</Safe></TabPanel>)}
            </TabPanels>
        </Frame>
    )
}

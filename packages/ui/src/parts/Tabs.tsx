'use client'

import type {ReactNode} from 'react'
import {SelectionIndicator} from 'react-aria-components/SelectionIndicator'
import {Tab, TabList, TabPanel, TabPanels, Tabs as Frame} from 'react-aria-components/Tabs'
import {Safe} from './Safe'
import s from './Tabs.module.css'

export interface TabView {
    id: string
    text: string
    body: ReactNode
}

/**
 * Parts of one page. The line slides to the one that is open
 */
export function Tabs({label, tabs, open, onOpen}: { label: string, tabs: TabView[], open: string, onOpen: (id: string) => void }) {
    return (
        <Frame className={s.tabs} selectedKey={open} onSelectionChange={(key) => onOpen(String(key))}>
            <TabList aria-label={label} className={s.list}>
                {tabs.map(({id, text}: TabView) => <Tab key={id} id={id} className={s.tab}>{text}<SelectionIndicator className={s.line}/></Tab>)}
            </TabList>
            <TabPanels className={s.panels}>
                {tabs.map(({id, body}: TabView) => <TabPanel key={id} id={id} className={s.panel}><Safe>{body}</Safe></TabPanel>)}
            </TabPanels>
        </Frame>
    )
}

'use client'

import {useState, type ReactNode} from 'react'
import {Dialog, DialogTrigger} from 'react-aria-components/Dialog'
import {Heading} from 'react-aria-components/Heading'
import {Menu, MenuItem, MenuSection, MenuTrigger} from 'react-aria-components/Menu'
import {Header} from 'react-aria-components/Header'
import {Modal, ModalOverlay} from 'react-aria-components/Modal'
import {Popover, type PopoverProps} from 'react-aria-components/Popover'
import {Sheet, SheetBackdrop, SheetContent, SheetOverlay} from 'react-aria-components/Sheet'
import {Text} from 'react-aria-components/Text'
import {Check, X, type LucideIcon} from 'lucide-react'
import {cx} from '../lib/cx'
import {useScreen} from '../lib/size'
import {useWords} from '../i18n'
import {IconPush} from './Push'
import s from './Float.module.css'

/**
 * What opens at a control and grows from it
 */
export function Pop({children, className, ...rest}: Omit<PopoverProps, 'className' | 'children'> & { children: ReactNode, className?: string }) {
    return <Popover offset={6} containerPadding={10} {...rest} className={cx('glass-over', s.pop, className)}>{children}</Popover>
}

/**
 * A control, and a popover with anything in it
 */
export function PopTrigger({trigger, label, children, className, placement}: { trigger: ReactNode, label: string, children: ReactNode | ((close: () => void) => ReactNode), className?: string, placement?: PopoverProps['placement'] }) {
    return (
        <DialogTrigger>
            {trigger}
            <Pop placement={placement} className={className}>
                <Dialog className={s.inner} aria-label={label}>{({close}: { close: () => void }) => typeof children === 'function' ? children(close) : children}</Dialog>
            </Pop>
        </DialogTrigger>
    )
}

export interface Item {
    id: string
    text: string
    /**
     * A second line: what it means, or why it cannot be done now
     */
    note?: string
    icon?: LucideIcon
    off?: boolean
    bad?: boolean
    href?: string
    act?: () => void
}

/**
 * A menu. With picked one of a section is ticked. What cannot be done now is there, off, with the reason
 */
export function Items({label, sections, picked, close}: { label: string, sections: { title?: string, items: Item[] }[], picked?: string[], close?: () => void }) {
    const choose = !!picked
    return (
        <Menu className={s.menu} aria-label={label} selectionMode={choose ? 'multiple' : 'none'} selectedKeys={picked} onClose={close} shouldFocusWrap
            disabledKeys={sections.flatMap((section: { items: Item[] }) => section.items.filter((item: Item) => item.off).map((item: Item) => item.id))}>
            {sections.map((section: { title?: string, items: Item[] }, i: number) => (
                <MenuSection key={section.title ?? i} className={s.section} aria-label={section.title ?? label}>
                    {section.title ? <Header className={s.heading}>{section.title}</Header> : null}
                    {section.items.map((item: Item) => (
                        <MenuItem key={item.id} id={item.id} className={s.item} textValue={item.text} data-bad={item.bad || undefined} href={item.href} shouldCloseOnSelect
                            onAction={item.act}>
                            {choose ? <Check className={s.tick} size={16} strokeWidth={2} aria-hidden/> : null}
                            {item.icon ? <item.icon className={s.icon} size={16} strokeWidth={1.75} aria-hidden/> : null}
                            <span className={s.words}>
                                <Text slot="label">{item.text}</Text>
                                {item.note ? <Text slot="description" className={s.note}>{item.note}</Text> : null}
                            </span>
                        </MenuItem>
                    ))}
                </MenuSection>
            ))}
        </Menu>
    )
}

export function MenuPush({trigger, placement, ...rest}: { trigger: ReactNode, placement?: PopoverProps['placement'], label: string, sections: { title?: string, items: Item[] }[], picked?: string[] }) {
    return (
        <MenuTrigger>
            {trigger}
            <Pop placement={placement}><Items {...rest}/></Pop>
        </MenuTrigger>
    )
}

export interface WindowProps {
    open: boolean
    onClose: () => void
    title: ReactNode
    /**
     * The name for who does not see it, when the title is more than a text
     */
    label?: string
    /**
     * Stays in sight below what scrolls
     */
    foot?: ReactNode
    width?: number
    /**
     * full: as high as the screen on a phone. Otherwise as high as what is in it
     */
    tall?: boolean
    /**
     * Something is destroyed here: it is announced as an alert, and a click beside it does not close it
     */
    alert?: boolean
    /**
     * onClose may not close it now, as something is being written or would be lost. Without this a sheet that is pulled down is
     * out of sight and still there
     */
    firm?: boolean
    children: ReactNode
}

/**
 * A question that has to be answered before one goes on: a window in the middle where there is room, a sheet from below on a
 * phone, which can be pulled down
 */
export function Window(props: WindowProps) {
    const {open, onClose, width = 560} = props
    //While it closes it shows what it showed: whoever opened it may have forgotten by then what it was about
    const [shown, setShown] = useState<WindowProps>(props)
    if (open && shown !== props) setShown(props)
    const {title, label, foot, tall, alert, firm, children}: WindowProps = open ? props : shown
    const {size, short} = useScreen()
    const {t} = useWords()
    const role = alert ? 'alertdialog' : 'dialog'
    const name: string | undefined = label ?? (typeof title === 'string' ? title : undefined)
    const change = (next: boolean): void => {
        if (!next) onClose()
    }
    const body: ReactNode = (
        <>
            <div className={s.top}>
                <Heading slot="title" className={s.title}>{title}</Heading>
                <IconPush icon={X} label={t.action.close} className={s.close} onPress={onClose}/>
            </div>
            <div className={s.body}>{children}</div>
            {foot ? <div className={s.foot}>{foot}</div> : null}
        </>
    )
    if (size === 'compact' || short) {
        return (
            <SheetOverlay isOpen={open} onOpenChange={change} preventDismissal={firm} className={s.over}>
                <SheetBackdrop data-dims className={s.dim} swipeAnimation="sheet-dim"/>
                <Sheet className={cx('glass-over', s.sheet)} data-tall={tall || undefined} overscrollPadding>
                    <div className={s.grip} aria-hidden/>
                    <SheetContent className={s.content} role={role} aria-label={name}>{body}</SheetContent>
                </Sheet>
            </SheetOverlay>
        )
    }
    return (
        <ModalOverlay isOpen={open} onOpenChange={change} isDismissable={!alert && !firm} data-dims className={s.backdrop}>
            <Modal className={cx('glass-over', s.window)} style={{maxWidth: width}}>
                <Dialog className={s.dialog} role={role} aria-label={name}>{body}</Dialog>
            </Modal>
        </ModalOverlay>
    )
}

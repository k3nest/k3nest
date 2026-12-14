'use client'

import type {ReactNode, Ref} from 'react'
import {Button, type ButtonProps} from 'react-aria-components/Button'
import {Tooltip, TooltipTrigger} from 'react-aria-components/Tooltip'
import type {LucideIcon} from 'lucide-react'
import {cx} from '../lib/cx'
import s from './Push.module.css'

export interface PushProps extends Omit<ButtonProps, 'children' | 'className'> {
    /**
     * main: the one thing to do here. plain: a button among others. quiet: only words until the pointer is on it.
     * danger: something is lost
     */
    look?: 'main' | 'plain' | 'quiet' | 'danger' | 'bad'
    icon?: LucideIcon
    round?: boolean
    small?: boolean
    className?: string
    children?: ReactNode
    ref?: Ref<HTMLButtonElement>
}

/**
 * A button with words
 */
export function Push({look = 'plain', icon: Icon, round, small, className, children, ...rest}: PushProps) {
    return (
        <Button {...rest} className={cx('ctl', s.push, className)} data-look={look} data-round={round || undefined} data-small={small || undefined}>
            {Icon ? <Icon className={s.icon} size={16} strokeWidth={1.75} aria-hidden/> : null}
            {children}
        </Button>
    )
}

export interface IconPushProps extends Omit<ButtonProps, 'children' | 'className'> {
    icon: LucideIcon
    /**
     * What it does. It is read out, and shown when the pointer rests on it
     */
    label: string
    keys?: string
    size?: number
    className?: string
    children?: ReactNode
    ref?: Ref<HTMLButtonElement>
}

/**
 * A button with a picture, for what everybody knows
 */
export function IconPush({icon: Icon, label, keys, size = 18, className, children, ...rest}: IconPushProps) {
    return (
        <TooltipTrigger delay={500} closeDelay={0}>
            <Button {...rest} aria-label={label} className={cx('ctl', s.only, className)}>
                <Icon size={size} strokeWidth={1.75} aria-hidden/>
                {children}
            </Button>
            <Tip>{label}{keys ? <kbd className={s.keys}>{keys}</kbd> : null}</Tip>
        </TooltipTrigger>
    )
}

export function Tip({children, placement}: { children: ReactNode, placement?: 'top' | 'bottom' | 'right' | 'left' }) {
    return <Tooltip className={s.tip} offset={6} placement={placement}>{children}</Tooltip>
}

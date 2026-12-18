'use client'

import type {ReactNode, Ref} from 'react'
import {Button, type ButtonProps} from 'react-aria-components/Button'
import {Tooltip, TooltipTrigger} from 'react-aria-components/Tooltip'
import {LoaderCircle, RefreshCw, RotateCcw, RotateCw, type LucideIcon} from 'lucide-react'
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
    /**
     * It cannot be done here, and pressing it says why: a disabled button has no tip, and a phone has none at all
     */
    off?: boolean
    className?: string
    children?: ReactNode
    ref?: Ref<HTMLButtonElement>
}

/**
 * The pictures that turn themselves while their button is busy; the others give way to a turning circle
 */
const TURNING: ReadonlySet<LucideIcon> = new Set([RefreshCw, RotateCw, RotateCcw])

/**
 * What a button shows while what it started goes on: React Aria only marks it, and the look of a busy button is ours
 */
const shownWhile = (Icon: LucideIcon | undefined, pending: boolean | undefined): { Shown?: LucideIcon, turning: boolean } =>
    pending ? {Shown: Icon && TURNING.has(Icon) ? Icon : LoaderCircle, turning: true} : {Shown: Icon, turning: false}

/**
 * A button with words
 */
export function Push({look = 'plain', icon, round, small, off, className, children, ...rest}: PushProps) {
    const {Shown, turning} = shownWhile(icon, rest.isPending)
    return (
        <Button {...rest} className={cx('ctl', s.push, className)} data-look={look} data-round={round || undefined} data-small={small || undefined} data-off={off || undefined}>
            {Shown ? <Shown className={cx(s.icon, turning && s.turning)} size={16} strokeWidth={1.75} aria-hidden/> : null}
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
    /**
     * As of a Push
     */
    off?: boolean
    className?: string
    children?: ReactNode
    ref?: Ref<HTMLButtonElement>
}

/**
 * A button with a picture, for what everybody knows
 */
export function IconPush({icon, label, keys, size = 18, off, className, children, ...rest}: IconPushProps) {
    const {Shown = icon, turning} = shownWhile(icon, rest.isPending)
    return (
        <TooltipTrigger delay={500} closeDelay={0}>
            <Button {...rest} aria-label={label} className={cx('ctl', s.only, className)} data-off={off || undefined}>
                <Shown className={turning ? s.turning : undefined} size={size} strokeWidth={1.75} aria-hidden/>
                {children}
            </Button>
            <Tip>{label}{keys ? <kbd className={s.keys}>{keys}</kbd> : null}</Tip>
        </TooltipTrigger>
    )
}

export function Tip({children, placement}: { children: ReactNode, placement?: 'top' | 'bottom' | 'right' | 'left' }) {
    return <Tooltip className={s.tip} offset={6} placement={placement}>{children}</Tooltip>
}

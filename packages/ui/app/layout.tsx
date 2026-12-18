import type {Viewport} from 'next'
import localFont from 'next/font/local'
import type {ReactNode} from 'react'
import '../src/styles/tokens.css'
import '../src/styles/base.css'
import {LOOK_SCRIPT} from '../src/lib/lookScript'
import {Start} from '../src/shell/Start'

export const viewport: Viewport = {
    width: 'device-width',
    initialScale: 1,
    viewportFit: 'cover',
    interactiveWidget: 'resizes-content',
    themeColor: [{media: '(prefers-color-scheme: light)', color: '#F2F4F8'}, {media: '(prefers-color-scheme: dark)', color: '#0A0C11'}]
}

//One font is shipped, for code: a terminal and YAML need the same width everywhere, and a clear 0 O 1 l I. The rest is the
//font of the system
const mono = localFont({src: './fonts/jetbrains-mono-latin.woff2', variable: '--font-jetbrains', weight: '100 800', display: 'swap', preload: false})

/**
 * The frame of every page. It is made once, at build time, for everybody: it holds no data and no words
 */
export default function RootLayout({children}: { children: ReactNode }) {
    return (
        <html lang="en" className={mono.variable} suppressHydrationWarning>
            {/* Not as metadata, nor app/icon.svg: they would be set again after every step to another page, over the name the page gives itself and the mark that somebody chose */}
            <head><title>K3Nest</title><link rel="icon" href="/icon.svg" type="image/svg+xml"/><script dangerouslySetInnerHTML={{__html: LOOK_SCRIPT}}/></head>
            <body><Start>{children}</Start></body>
        </html>
    )
}

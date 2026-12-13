import type {Metadata} from 'next'
import type {ReactNode} from 'react'

export const metadata: Metadata = {
    title: 'k3nest'
}

export default function rootLayout({children}: { children: ReactNode }) {
    return (
        <html lang="en">
            <body>{children}</body>
        </html>
    )
}

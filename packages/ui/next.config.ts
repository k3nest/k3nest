import type {NextConfig} from 'next'

const development: boolean = process.env.NODE_ENV === 'development'

/**
 * The pages are files: the supervisor serves them, and renders nothing. A page is made once for everybody, so it holds no
 * data, and an object is named in the query (/workload/?ns=shop&name=web), as there is no page for each object
 */
const nextConfig: NextConfig = {
    trailingSlash: true,
    images: {unoptimized: true},
    devIndicators: false,
    //With it, modules of React Aria that import each other lose an export in the built pages, and no menu opens. The
    //development server does not show it. Seen with Next.js 16.5.1 and react-aria-components 1.23.0
    experimental: {turbopackScopeHoisting: false},
    //Or the development server writes a file of its own into the repository
    agentRules: false,
    //Given also when it is not set: only a value that is known while the pages are built keeps the demonstration out of them
    env: {NEXT_PUBLIC_DEMO: process.env.NEXT_PUBLIC_DEMO ?? ''},
    ...(development
        //The development server passes the API on to a supervisor started with npm run dev in packages/app
        ? {rewrites: async () => [{source: '/api/:path*', destination: 'http://127.0.0.1:8080/api/:path*'}]}
        : {output: 'export' as const})
}

export default nextConfig

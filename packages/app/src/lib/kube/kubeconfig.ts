/**
 * What the kubeconfig of k3s holds: whom to trust, and the certificate of the administrator
 */
export interface KubeCredentials {
    authority: string
    certificate: string
    key: string
}

/**
 * Read the kubeconfig that k3s writes: one cluster, one user, the files in it as base64. The address in it is not used, as
 * it is the one for a program outside of the container
 * @param content
 */
export function readKubeconfig(content: string): KubeCredentials {
    const field = (name: string): string => {
        const value: string | undefined = content.match(new RegExp(`^\\s*${name}:\\s*"?([A-Za-z0-9+/=]+)"?\\s*$`, 'm'))?.[1]
        const decoded: string = Buffer.from(value ?? '', 'base64').toString('latin1')
        //What it holds is not said: it opens the whole cluster
        if (!decoded.includes('-----BEGIN ')) throw new TypeError(`The kubeconfig has no ${name}`)
        return decoded
    }
    return {authority: field('certificate-authority-data'), certificate: field('client-certificate-data'), key: field('client-key-data')}
}

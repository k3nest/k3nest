import {existsSync} from 'node:fs'
import {readdir} from 'node:fs/promises'

/**
 * An interface that only the host has: a container has its own network namespace, whose interfaces have no hardware behind
 * them, be it a bridge or a macvlan of Docker
 * @param directory where the system lists the interfaces
 * @returns its name, undefined in a network namespace of our own
 */
export async function hostInterface(directory: string = '/sys/class/net'): Promise<string | undefined> {
    const names: string[] = await readdir(directory).catch((): string[] => [])
    return names.find((name: string): boolean => name === 'docker0' || existsSync(`${directory}/${name}/device`))
}

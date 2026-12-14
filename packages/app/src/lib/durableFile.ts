import {type FileHandle, open, rename} from 'node:fs/promises'
import path from 'node:path'

/**
 * Make the creations, the renamings and the removals of files in a directory survive a power cut
 * @param directory
 */
export async function syncDirectory(directory: string): Promise<void> {
    const handle: FileHandle = await open(directory)
    try {
        await handle.sync()
    } finally {
        await handle.close()
    }
}

/**
 * Write a file whole: aside, down to the disk, then renamed. Whoever reads it finds the old content or the new one,
 * whenever the process or the power ends; once this returns, the new one stays
 * @param file
 * @param content
 */
export async function writeDurably(file: string, content: string | Buffer): Promise<void> {
    const temporary: string = `${file}.tmp`
    const handle: FileHandle = await open(temporary, 'w', 0o600)
    try {
        await handle.writeFile(content)
        await handle.sync()
    } finally {
        await handle.close()
    }
    await rename(temporary, file)
    //The new name is in the directory, which has to reach the disk too
    await syncDirectory(path.dirname(file))
}

import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {mkdtempSync, rmSync} from 'node:fs'
import {createServer, type Server, type Socket} from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {qmp} from '../lib/qmp.js'

describe('QMP', (): void => {
    const directory: string = mkdtempSync(path.join(tmpdir(), 'k3nest-qmp-'))
    const socketPath: string = path.join(directory, 'qmp')
    const received: string[] = []

    //Answers as QEMU does, with events between the answers; silent to the command "stuck"
    const qemu: Server = createServer((socket: Socket): void => {
        socket.write('{"QMP": {"version": {}, "capabilities": []}}\r\n')
        createInterface({input: socket}).on('line', (line: string): void => {
            const {execute} = JSON.parse(line) as { execute: string }
            received.push(execute)
            if (execute === 'stuck') return
            if (execute === 'unknown') return void socket.write('{"error": {"class": "CommandNotFound", "desc": "The command unknown has not been found"}}\r\n')
            socket.write('{"event": "POWERDOWN", "timestamp": {}}\r\n{"return": {}}\r\n')
        })
    })

    before((): Promise<void> => new Promise((resolve: () => void): unknown => qemu.listen(socketPath, resolve)))

    after((): void => {
        qemu.close()
        rmSync(directory, {recursive: true})
    })

    it('negotiates the capabilities, then gives the command', async (): Promise<void> => {
        assert.deepStrictEqual(await qmp(socketPath, 'system_powerdown'), {})
        assert.deepStrictEqual(received, ['qmp_capabilities', 'system_powerdown'])
    })

    it('fails with the error of QEMU', async (): Promise<void> => {
        await assert.rejects(qmp(socketPath, 'unknown'), /The command unknown has not been found/)
    })

    it('fails when QEMU does not answer, or is not there', async (): Promise<void> => {
        await assert.rejects(qmp(socketPath, 'stuck', 200), /no answer to stuck/)
        await assert.rejects(qmp(path.join(directory, 'none'), 'system_powerdown'), /ENOENT/)
    })
})

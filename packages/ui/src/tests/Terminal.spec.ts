import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {logOf, readLog} from '../pod/steps.ts'
import {endingOf, framed, shellPath, sized, STREAMS} from '../terminal/protocol.ts'

describe('the words a terminal and Kubernetes speak', () => {
    it('puts the stream before what is typed, whatever is typed', () => {
        assert.deepEqual([...framed(STREAMS.input, 'ls\r')], [0, 108, 115, 13])
        assert.deepEqual([...framed(STREAMS.input, '中')], [0, 0xe4, 0xb8, 0xad])
        assert.deepEqual([...framed(STREAMS.input, '')], [0])
        assert.equal(new TextDecoder().decode(sized(80, 24).subarray(1)), '{"Width":80,"Height":24}')
        assert.equal(sized(80, 24)[0], 4)
    })

    it('asks for a shell in exactly one container, and no name can add anything to that', () => {
        const url: URL = new URL(shellPath('a/b', 'p?x=1', 'c&command=rm'), 'http://k3nest')
        assert.equal(url.pathname, '/api/v1/namespaces/a%2Fb/pods/p%3Fx%3D1/exec')
        assert.equal(url.searchParams.get('container'), 'c&command=rm')
        assert.equal(url.searchParams.getAll('command').length, 3)
        assert.equal(url.searchParams.get('tty'), 'true')
    })

    it('tells how a shell ended', () => {
        const failure = (message: string, causes?: object[]): string => JSON.stringify({status: 'Failure', message, ...causes ? {details: {causes}} : {}})
        assert.deepEqual(endingOf('{"status":"Success"}'), {how: 'exited', code: 0})
        assert.deepEqual(endingOf(failure('command terminated with exit code 130', [{reason: 'ExitCode', message: '130'}])), {how: 'exited', code: 130})
        //As containerd says it, and as older runtimes did
        assert.equal(endingOf(failure('OCI runtime exec failed: exec failed: unable to start container process: exec: "/bin/sh": stat /bin/sh: no such file or directory')).how, 'noShell')
        assert.equal(endingOf(failure('exec: "/bin/sh": executable file not found in $PATH')).how, 'noShell')
        assert.equal(endingOf(failure('container not found ("web")')).how, 'gone')
        //A program that did run and said so itself is no missing shell
        assert.equal(endingOf(failure('no such file or directory', [{reason: 'ExitCode', message: '127'}])).how, 'exited')
        assert.deepEqual(endingOf(failure('something else')), {how: 'failed', raw: 'something else'})
        assert.deepEqual(endingOf('not json'), {how: 'failed', raw: 'not json'})
    })
})

describe('the log that stands in the address', () => {
    it('comes back as it was', () => {
        for (const choice of [{pod: 'web-1', container: 'main', previous: false}, {pod: 'web-1', container: 'main', previous: true}]) assert.deepEqual(readLog(logOf(choice)), choice)
        assert.deepEqual(readLog(undefined), {previous: false})
    })
})

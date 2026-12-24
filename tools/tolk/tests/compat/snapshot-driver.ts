import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { digest, readLock } from '../../src/proof.ts'

// Both the unpacked candidate and the public installer put source beside the driver
export function installedSnapshotDriver(home: string, override?: string) {
    const tool = realpathSync(home)
    const cli = join(tool, 'src/cli.ts')
    const source = realpathSync(join(tool, '../source'))
    if (override) assert.equal(realpathSync(override), source, 'RATTLE_SOURCE selects a different compiler')
    const { revision, compiler } = readLock(join(tool, 'examples/pair/verification/toolchain.lock.json'))
    for (const root of [tool, join(source, 'rattle/build')]) {
        const path = join(root, 'REVISION')
        assert.equal(readFileSync(path, 'utf8').trim(), revision, path)
    }
    assert.equal(digest(join(source, 'rattle/build/rattle')), compiler, 'Unexpected compiler digest')
    const help = spawnSync(process.execPath, [cli, 'help', '--json'], { encoding: 'utf8' })
    if (help.error) throw help.error
    assert.equal(help.status, 0, help.stderr || cli)
    const { commands } = JSON.parse(help.stdout)
    assert.ok(
        Array.isArray(commands) && commands.some((usage) => usage.startsWith('snapshot run ')),
        `The driver at ${revision} has no snapshot run command`
    )
    function checkModel(model: { revision: string; compiler: string }) {
        assert.equal(model.revision, revision, 'Different compiler revision in snapshot')
        assert.equal(model.compiler, compiler, 'Different compiler digest in snapshot')
    }
    return { cli, source, checkModel, identity: { revision, compiler, driver: digest(cli) } }
}

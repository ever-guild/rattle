import { spawnSync } from 'node:child_process'
import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonical, requireEvidence, root } from '../data.ts'
import { builds, corpus } from './corpus.ts'

const project = 'tools/tolk/research/evaa/'
const driver = project + 'reference/check.sh'
export const getterInputs = [
    'Acton.toml',
    'LICENSE.md',
    'contracts',
    'tests/books.tolk',
    'reference/check.sh',
    'reference/getters.tolk.in',
    'reference/positions.tolk.in',
    'reference/package.json',
    'reference/package-lock.json'
].map((p) => project + p)
export const buildTimeoutMs = 600000

export function checkBuild(dir: string) {
    const files = builds.flatMap((b) => ['master', 'user', 'inputs'].map((k) => b + '-' + k + '.boc')).sort()
    requireEvidence(
        lstatSync(dir).isDirectory() &&
            canonical(readdirSync(dir).sort()) === canonical(files) &&
            files.every((f) => lstatSync(join(dir, f)).isFile()),
        'Unexpected EVAA build outputs'
    )
    // corpus checks the compiler bytes, the mounted images and storage, and
    // all six raw Acton calls per build against the independent fixture.
    return corpus(dir)
}

export function rebuild() {
    const scratch = mkdtempSync(join(tmpdir(), 'evaa-rebuild-'))
    try {
        const out = join(scratch, 'capture')
        const p = spawnSync('bash', [driver, '--capture', out], {
            cwd: root,
            timeout: buildTimeoutMs,
            encoding: 'utf8',
            maxBuffer: 4 << 20
        })
        if (p.error) throw p.error
        requireEvidence(
            p.status === 0 && p.signal === null,
            'EVAA capture failed ' + (p.stdout + p.stderr).slice(-1000)
        )
        const fresh = checkBuild(out)
        requireEvidence(canonical(fresh) === canonical(corpus()), 'Different EVAA programs, storage or calls')
        return fresh
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
}

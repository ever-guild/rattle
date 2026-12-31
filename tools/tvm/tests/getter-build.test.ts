import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { root } from '../lib/data.ts'
import { checkBuild } from '../lib/getter/build.ts'
import { builds, corpus, fixtures } from '../lib/getter/corpus.ts'

test('the fresh build requires the exact compiler images and Acton exports as regular files', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'getter-build-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const target = join(dir, 'tolk-user.boc')
    for (const build of builds)
        for (const kind of ['inputs', 'master', 'user']) {
            const f = build + '-' + kind + '.boc'
            copyFileSync(join(fixtures, f), join(dir, f))
        }
    assert.deepEqual(checkBuild(dir), corpus())
    copyFileSync(join(dir, 'func-user.boc'), target)
    assert.throws(() => checkBuild(dir), /Different EVAA artifact tolk-user/)
    rmSync(target)
    assert.throws(() => checkBuild(dir), /Unexpected EVAA build outputs/)
    symlinkSync(join(fixtures, 'tolk-user.boc'), target)
    assert.throws(() => checkBuild(dir), /Unexpected EVAA build outputs/)
    rmSync(target)
    copyFileSync(join(fixtures, 'tolk-user.boc'), target)
    writeFileSync(join(dir, 'extra'), '')
    assert.throws(() => checkBuild(dir), /Unexpected EVAA build outputs/)
})

test('EVAA refuses a substituted source archive and preserves a pre-existing capture directory', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'getter-rebuild-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const target = join(dir, 'upstream.tar.gz')
    writeFileSync(target, 'different source')
    function build(...args: string[]) {
        return spawnSync('bash', [join(root, 'tools/tolk/research/evaa/reference/check.sh'), ...args], {
            cwd: dir,
            env: { PATH: process.env.PATH, EVAA_ARCHIVE: target },
            encoding: 'utf8',
            timeout: 10000
        })
    }
    const invalid = build()
    assert.equal(invalid.status, 1)
    assert.match(invalid.stdout, /upstream.tar.gz: FAILED/)
    const existing = build('--capture', dir)
    assert.equal(existing.status, 2)
    assert.match(existing.stderr, /already exists/)
})

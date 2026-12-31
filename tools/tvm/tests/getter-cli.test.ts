import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { corpus } from '../lib/getter/corpus.ts'

const cliPath = join(import.meta.dirname, '../cli.ts')
const examples = corpus()

function scratch(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm-getter-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

function cli(cwd: string, expected: number, ...args: string[]) {
    const result = spawnSync(process.execPath, [cliPath, ...args, '--json'], {
        cwd,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', CI: '1' },
        timeout: 30000
    })
    assert.equal(result.status, expected, result.stderr + result.stdout)
    return JSON.parse(result.stdout)
}

test('CLI runs a frozen getter case and replays its bundle without external tools', (t) => {
    const dir = scratch(t)
    const run = cli(dir, 0, 'run', '--profile', 'cp0-getter-v1', '--case', 'tolk-borrow-round')
    assert.equal(run.status, 0)
    assert.equal(run.profile, 'cp0-getter-v1')
    assert.equal(run.terminal, 'halt')
    assert.equal(run.comparison, 'not-run')
    assert.deepEqual(run.observation.stack, ['-2'])

    const replay = cli(dir, 0, 'replay', '--bundle', run.bundle, '--index-sha256', run.indexSha256)
    assert.equal(replay.status, 0)
    assert.equal(replay.replayed, true)
    assert.equal(replay.terminal, 'halt')
    assert.equal(replay.requestSha256, run.requestSha256)
    assert.equal(replay.steps, run.steps)
})

test('CLI accepts a request-file cutoff and replays the same prefix', (t) => {
    const dir = scratch(t)
    const source = examples.find((item) => item.input.case === 'func-totals')!
    const request = join(dir, 'cutoff.json')
    writeFileSync(request, JSON.stringify({ ...source.input, fuel: 1 }) + '\n')

    const run = cli(dir, 5, 'run', '--request', request)
    assert.equal(run.status, 5)
    assert.equal(run.terminal, 'cutoff')
    assert.equal(run.steps, 1)
    assert.equal(run.comparison, 'not-run')
    const replay = cli(dir, 5, 'replay', '--bundle', run.bundle, '--index-sha256', run.indexSha256)
    assert.equal(replay.replayed, true)
    assert.equal(replay.terminal, 'cutoff')
    assert.equal(replay.steps, 1)
})

test('CLI refuses unknown cases, mixed request selectors and extra flags', (t) => {
    const dir = scratch(t)
    const request = join(dir, 'valid.json')
    writeFileSync(request, JSON.stringify(examples[0]!.input) + '\n')

    const unknown = cli(dir, 2, 'run', '--profile', 'cp0-getter-v1', '--case', 'not-a-case')
    assert.equal(unknown.code, 'UNSUPPORTED_PROFILE')

    const mixed = cli(
        dir,
        2,
        'run',
        '--request',
        request,
        '--profile',
        'cp0-getter-v1',
        '--case',
        examples[0]!.input.case
    )
    assert.equal(mixed.code, 'USAGE')

    const extra = cli(
        dir,
        2,
        'run',
        '--profile',
        'cp0-getter-v1',
        '--case',
        examples[0]!.input.case,
        '--sources',
        join(dir, 'unused')
    )
    assert.equal(extra.code, 'USAGE')
})

test('CLI compare without sources stops before starting reference tools', (t) => {
    const dir = scratch(t)
    const result = cli(
        dir,
        5,
        'compare',
        '--profile',
        'cp0-getter-v1',
        '--case',
        'tolk-borrow-round',
        '--references',
        'lean,fift'
    )
    assert.equal(result.code, 'MISSING_SOURCES')
    assert.equal(result.comparison, 'incomplete')
})

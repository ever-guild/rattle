import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { openBundle } from '../lib/files.ts'
import { digest, hash, read } from '../lib/data.ts'
import { corpus } from '../lib/getter/corpus.ts'
import { lock } from '../lib/sources.ts'
import { candidate } from '../lib/getter/gate.ts'
import { archived, compare } from '../lib/getter/references.ts'
import { replayGetter, saveGetter } from '../lib/getter/bundle.ts'
import type { Candidate } from '../lib/getter/types.ts'

const examples = corpus()
const example = examples.find((item) => item.input.case === 'func-totals')!
const input = example.input

function scratch(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm-getter-bundle-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

function save(dir: string, value: unknown, mode: 'run' | 'compare' = 'run', sources?: string) {
    return saveGetter(dir, mode, Buffer.from(JSON.stringify(value)), undefined, sources)
}

function reindex(bundle: string, path: string, value: unknown) {
    const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n')
    writeFileSync(join(bundle, path), bytes)
    const indexPath = join(bundle, 'index.json')
    const index = read<{ files: { path: string; bytes: number; sha256: string }[] }>(indexPath)
    const entry = index.files.find((file) => file.path === path)!
    entry.bytes = bytes.length
    entry.sha256 = hash(bytes)
    writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n')
    return digest(indexPath)
}

function replay(bundle: string, pin: string) {
    return replayGetter(bundle, pin, openBundle(bundle, pin))
}

function offlineReplay(bundle: string, pin: string) {
    const result = replay(bundle, pin)
    if (!('replayed' in result)) assert.fail('Expected offline replay result')
    return result
}

test('saveGetter run bundles replay offline and preserve comparison of frozen references', (t) => {
    const dir = scratch(t)
    const run = save(dir, input)
    assert.equal(run.status, 0)
    assert.equal(run.terminal, 'halt')
    assert.equal(run.comparison, 'not-run')
    const replayed = offlineReplay(run.bundle, run.indexSha256)
    assert.equal(replayed.replayed, true)
    assert.equal(replayed.status, 0)
    assert.equal(replayed.terminal, 'halt')

    const localCandidate = candidate(input, examples)
    assert.equal(compare(localCandidate, archived(input)).comparison, 'matched')
})

test('saveGetter compare and replay report failed fresh capture as incomplete offline evidence', (t) => {
    const dir = scratch(t)
    const missingSources = join(dir, 'no-reference-checkouts')
    const saved = save(dir, input, 'compare', missingSources)
    assert.equal(saved.status, 5)
    assert.equal(saved.comparison, 'incomplete')
    assert.equal(saved.referenceFailure, 'FRESH_CAPTURE_FAILED')
    const report = offlineReplay(saved.bundle, saved.indexSha256)
    assert.equal(report.replayed, true)
    assert.equal(report.status, 5)
    assert.equal(report.comparison, 'incomplete')
})

test('fuel one saves and replays the checked prefix cutoff', (t) => {
    const dir = scratch(t)
    const limited = { ...input, fuel: 1 }
    const saved = save(dir, limited)
    assert.equal(saved.status, 5)
    assert.equal(saved.terminal, 'cutoff')
    assert.equal(saved.steps, 1)
    const replayed = offlineReplay(saved.bundle, saved.indexSha256)
    assert.equal(replayed.replayed, true)
    assert.equal(replayed.terminal, 'cutoff')
    assert.equal(replayed.steps, 1)
    assert.equal(replayed.comparison, 'not-run')
})

test('reindexed edits to a trace or pinned references do not validate on replay', (t) => {
    const dir = scratch(t)
    const run = save(dir, input)
    const tracePath = join(run.bundle, 'trace.json')
    const trace = read<Candidate['trace']>(tracePath)
    trace.events[0]!.charge += 1
    const tracePin = reindex(run.bundle, 'trace.json', trace)
    assert.throws(() => replay(run.bundle, tracePin), /trace\.json does not follow/)

    const compareBundle = save(dir, input, 'compare', join(dir, 'absent-sources'))
    const referencesPath = join(compareBundle.bundle, 'references.json')
    const references = read<{ runs: { lean: { stdout: string } }[] }>(referencesPath)
    const lean = JSON.parse(references.runs[0]!.lean.stdout)
    lean.steps[0].site.word = String(BigInt(lean.steps[0].site.word) + 1n)
    references.runs[0]!.lean.stdout = JSON.stringify(lean)
    const referencesPin = reindex(compareBundle.bundle, 'references.json', references)
    assert.throws(() => replay(compareBundle.bundle, referencesPin), /Changed pinned getter capture/)
})

test('malformed requests and valid cross-bound requests are rejected', (t) => {
    const dir = scratch(t)
    assert.throws(() => saveGetter(dir, 'run', Buffer.from('{')), { code: 'INVALID_REQUEST' })

    const saved = save(dir, input)
    const other = examples.find((item) => item.input.case === 'func-supplier')!.input
    const pin = reindex(saved.bundle, 'request.json', other)
    assert.throws(() => replay(saved.bundle, pin), /does not follow from the profile request/)
})

test('a reindexed failed comparison cannot promote the unchanged archive to fresh evidence', (t) => {
    const dir = scratch(t)
    const saved = save(dir, input, 'compare', join(dir, 'no-sources'))
    const report = read<Record<string, unknown>>(join(saved.bundle, 'report.json'))
    const pair = archived(input)!
    delete report.referenceFailure
    Object.assign(report, compare(candidate(input), pair), { status: 0 })
    reindex(saved.bundle, 'report.json', report)
    pair.origin = 'fresh'
    pair.binaries.fift = lock.fift.referenceBuildSha256
    const pin = reindex(saved.bundle, 'references.json', pair)
    assert.throws(() => replay(saved.bundle, pin), /Different getter invocation/)
})

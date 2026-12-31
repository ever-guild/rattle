import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Failure } from '../lib/data.ts'
import { candidate } from '../lib/getter/gate.ts'
import { corpus } from '../lib/getter/corpus.ts'
import { archive, archived, compare, inspectPair, readPairs } from '../lib/getter/references.ts'
import type { Capture } from '../lib/references.ts'
import { lock } from '../lib/sources.ts'

const examples = corpus()
const example = examples.find((item) => item.input.case === 'func-totals')!
const input = example.input
const acton = example.acton
const result = candidate(input, examples)
const pinned = archived(input)!
const capture = pinned.runs[0]
const failure = (fn: () => unknown) => assert.throws(fn, Failure)
const copy = (value: Capture): Capture => structuredClone(value)
const lean = (value: Capture) => JSON.parse(value.lean.stdout)

test('real frozen getter pair matches the candidate and is bound to the exact request', () => {
    assert.equal(compare(result, pinned).comparison, 'matched')
    assert.equal(readPairs(pinned, [input]).runs.length, 1)
    assert.equal(
        compare({ ...result, input: { ...input, case: 'func-supplier' } }, pinned).comparison,
        'incomplete'
    )
    failure(() => readPairs(pinned, [{ ...input, case: 'func-supplier' }]))
})

test('valid raw Lean word and Acton amount changes are disagreements', () => {
    const changedLean = copy(capture)
    const parsed = lean(changedLean)
    parsed.steps[0].site.word = String(BigInt(parsed.steps[0].site.word) + 1n)
    changedLean.lean.stdout = JSON.stringify(parsed)
    const leanDiff = inspectPair(result, changedLean, acton)
    assert.equal(leanDiff.comparison, 'mismatch')
    assert.equal(leanDiff.firstDifference?.path, '/steps/0/site')
    assert.equal(leanDiff.firstDifference?.source, 'lean')

    const changedActon = { ...acton, stack: [String(BigInt(acton.stack[0]) + 1n), ...acton.stack.slice(1)] }
    const actonDiff = inspectPair(result, capture, changedActon)
    assert.equal(actonDiff.comparison, 'mismatch')
    assert.equal(actonDiff.firstDifference?.path, '/stack/0')
    assert.equal(actonDiff.firstDifference?.source, 'acton')
})

test('swapping the final two Fift stack values is a disagreement', () => {
    const changed = copy(capture)
    const rows = changed.fift.stdout.trimEnd().split('\n')
    const first = rows.findIndex((line) => line.startsWith('STACK\t0\t'))
    const second = rows.findIndex((line) => line.startsWith('STACK\t1\t'))
    assert.notEqual(first, -1)
    assert.notEqual(second, -1)
    const value0 = rows[first].split('\t')[2]
    const value1 = rows[second].split('\t')[2]
    rows[first] = `STACK\t0\t${value1}`
    rows[second] = `STACK\t1\t${value0}`
    changed.fift.stdout = rows.join('\n') + '\n'

    const diff = inspectPair(result, changed, acton)
    assert.equal(diff.comparison, 'mismatch')
    assert.equal(diff.firstDifference?.path, '/stack/0')
    assert.equal(diff.firstDifference?.source, 'fift')
})

test('malformed runner output and nonzero process status are incomplete evidence', () => {
    const malformed = copy(capture)
    malformed.lean.stdout = '{'
    assert.equal(compare(result, { ...pinned, runs: [malformed] }).comparison, 'incomplete')

    const failed = copy(capture)
    failed.fift.status = 1
    assert.equal(compare(result, { ...pinned, runs: [failed] }).comparison, 'incomplete')
})

test('pinned and fresh references require the adapter and runner identities', () => {
    for (const changed of [
        { ...pinned, adapterSha256: '0'.repeat(64) },
        { ...pinned, binaries: { ...pinned.binaries, lean: '0'.repeat(64) } },
        { ...pinned, binaries: { ...pinned.binaries, lake: '0'.repeat(64) } },
        { ...pinned, binaries: { ...pinned.binaries, fift: '0'.repeat(64) } }
    ])
        failure(() => readPairs(changed, [input]))

    const archivedReferences = archive()
    const fresh = {
        ...archivedReferences,
        origin: 'fresh' as const,
        binaries: { ...archivedReferences.binaries, fift: lock.fift.referenceBuildSha256 },
        runs: [capture]
    }
    // A replacement outer index cannot turn raw archive records into a fresh comparison.
    failure(() => readPairs(fresh, [input]))
    failure(() => readPairs({ ...pinned, origin: 'fresh' }, [input], pinned.binaries.fift))
    assert.equal(compare(result, fresh).comparison, 'incomplete')
    const stub = copy(capture)
    const oldTag = lean(stub).invocation,
        newTag = ['fresh', capture.inputSha256, fresh.binaries.fift].join('/')
    stub.lean.stdout = stub.lean.stdout.replace(oldTag, newTag)
    failure(() => readPairs({ ...fresh, runs: [stub] }, [input]))
    stub.fift.stdout = stub.fift.stdout.replace(oldTag, newTag)
    fresh.runs = [stub]
    assert.equal(readPairs(fresh, [input]).origin, 'fresh')
    for (const changed of [
        { ...fresh, adapterSha256: '0'.repeat(64) },
        { ...fresh, binaries: { ...fresh.binaries, lean: '0'.repeat(64) } },
        { ...fresh, binaries: { ...fresh.binaries, lake: '0'.repeat(64) } },
        { ...fresh, binaries: { ...fresh.binaries, fift: '0'.repeat(64) } }
    ])
        failure(() => readPairs(changed, [input]))
    failure(() => readPairs(fresh, [input], '0'.repeat(64)))
    assert.equal(fresh.binaries.fift, lock.fift.referenceBuildSha256)
})

test('both adapters bind their decoded code, data, address, balance and arguments before comparison', () => {
    const changed = copy(capture)
    const output = lean(changed)
    for (let i = 0; i < output.inputs.length; i++) {
        const inputs = [...output.inputs]
        inputs[i] = i < 3 ? '0'.repeat(64) : '1234'
        changed.lean.stdout = JSON.stringify({ ...output, inputs })
        failure(() => inspectPair(result, changed, acton))
    }
    for (const name of ['CODE', 'DATA', 'ADDRESS', 'BALANCE', 'ARG']) {
        const fift = copy(capture)
        fift.fift.stdout = fift.fift.stdout.replace(name + '\t', name + '\t0')
        failure(() => inspectPair(result, fift, acton))
    }
})

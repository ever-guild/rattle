import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { archive, compare, inspectPair, readPairs } from '../lib/cells/references.ts'
import { candidate } from '../lib/cells/gate.ts'
import { encodeBoc } from '../lib/cells/boc.ts'
import { Failure, identity, model, read } from '../lib/data.ts'
import { lock } from '../lib/sources.ts'
import type { Capture } from '../lib/references.ts'
import type { References } from '../lib/reference-set.ts'
import { profile, type Request } from '../lib/cells/types.ts'

const programsFile = join(model, 'fixtures', profile, 'programs.json')
const inputs = read<Request[]>(programsFile)
const pinned = archive() as References
const pairs = readPairs(pinned, inputs)
const byCase = new Map(inputs.map((input, i) => [input.case, { input, capture: pairs.runs[i]! }]))
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function item(name: string) {
    const found = byCase.get(name)
    assert.ok(found, `missing archived case ${name}`)
    return found
}

// Rebinding as fresh lets the semantic projection tests exercise changed JSON
// after its request identity has been recalculated, without requiring runners.
function freshCapture(input: Request, raw: Capture) {
    const capture = json(raw)
    capture.inputSha256 = identity(input)
    const refs = readPairs(
        {
            ...json(pinned),
            origin: 'fresh',
            binaries: { ...pinned.binaries, fift: lock.fift.referenceBuildSha256 },
            runs: [capture]
        },
        [input]
    )
    return refs.runs[0]!
}

function mutateLean(capture: Capture, change: (output: any) => void) {
    const output = JSON.parse(capture.lean.stdout)
    change(output)
    capture.lean.stdout = JSON.stringify(output)
}

function alteredPair(name: string, change: (output: any) => void) {
    const { input, capture: original } = item(name)
    const c = candidate(input)
    const altered = freshCapture(input, json(original))
    mutateLean(altered, change)
    return { c, altered }
}

function inspected(name: string, change: (output: any) => void) {
    const pair = alteredPair(name, change)
    return { ...pair, result: inspectPair(pair.c, pair.altered) }
}

test('reads and inspects all 90 pinned programs against their paired captures', () => {
    assert.equal(inputs.length, 90)
    assert.equal(pairs.runs.length, inputs.length)
    for (let i = 0; i < inputs.length; i++) {
        const c = candidate(inputs[i]!)
        const result = inspectPair(c, pairs.runs[i]!)
        assert.equal(
            result.comparison,
            'matched',
            `${inputs[i]!.case}: ${JSON.stringify(result.firstDifference)}`
        )
    }
})

test('fresh captures with recomputed request identity expose a wrong gas result', () => {
    const { result } = inspected('dict-256-forty-two', (output) => {
        const observation = output.observation
        observation.gasConsumed = String(BigInt(observation.gasConsumed) + 1n)
        observation.gasRemaining = String(
            BigInt(item('dict-256-forty-two').input.gasLimit) - BigInt(observation.gasConsumed)
        )
    })
    assert.equal(result.comparison, 'mismatch')
    assert.equal(result.firstDifference?.path, '/gasConsumed')
    assert.equal(result.firstDifference?.source, 'lean')
})

test('keeps committed cells distinct from changed live C4/C5', () => {
    const { result } = inspected('commit-then-fail', (output) => {
        output.observation.committedState.c4 = output.observation.liveC4
    })
    assert.equal(result.comparison, 'mismatch')
    assert.equal(result.firstDifference?.path, '/committedState')
})

test('compares bit order from the canonical BoC, not only a stack tag', () => {
    const { result } = inspected('tuples', (output) => {
        output.observation.stack[2].cell = encodeBoc([{ bits: '0', refs: [] }])
    })
    assert.equal(result.comparison, 'mismatch')
    assert.equal(result.firstDifference?.path, '/stack/2')
})

test('detects changed tuple nesting and changed nested value type', () => {
    const flattened = inspected('nested-tuple', (output) => {
        const outer = output.observation.stack[0].tuple
        outer[0] = outer[0].tuple[0]
    })
    assert.equal(flattened.result.firstDifference?.path, '/stack/0')

    const changedType = inspected('nested-tuple', (output) => {
        output.observation.stack[0].tuple[0].tuple[2] = { int: '0' }
    })
    assert.equal(changedType.result.firstDifference?.path, '/stack/0')
})

test('classifies a noncanonical BoC as incomplete evidence', () => {
    const { c, altered } = alteredPair('tuples', (output) => {
        const valid = encodeBoc([{ bits: '1', refs: [] }])
        output.observation.stack[2].cell = valid.slice(0, -2) + '80'
    })
    assert.throws(() => inspectPair(c, altered), Failure)
    assert.equal(compare(c, { ...pairs, origin: 'fresh', runs: [altered] }).comparison, 'incomplete')
})

test('distinguishes timeout or missing runner evidence from a semantic mismatch', () => {
    const { input, capture } = item('empty')
    const c = candidate(input)
    for (const change of [
        (run: Capture) => {
            run.lean.status = 124
        },
        (run: Capture) => {
            run.fift.status = null
            run.fift.stdout = ''
        }
    ]) {
        const altered = freshCapture(input, json(capture))
        change(altered)
        const report = compare(c, { ...pairs, origin: 'fresh', runs: [altered] })
        assert.equal(report.comparison, 'incomplete')
        assert.equal(report.firstDifference, null)
    }
})

test('does not allow a pinned pair to be rebound to a different request identity', () => {
    const { input, capture } = item('empty')
    const rebound = { ...input, case: 'rebound-empty' }
    const run = json(capture)
    run.inputSha256 = identity(rebound)
    assert.throws(() => readPairs({ ...json(pinned), runs: [run] }, [rebound]), Failure)
})

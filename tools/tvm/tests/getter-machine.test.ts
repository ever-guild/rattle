import assert from 'node:assert/strict'
import { test } from 'node:test'
import { corpus } from '../lib/getter/corpus.ts'
import { heap } from '../lib/getter/heap.ts'
import { execute } from '../lib/getter/machine.ts'
import type { Candidate } from '../lib/getter/types.ts'

const examples = corpus()
const candidates = examples.map(({ input }) => execute(input))

const expected: Record<string, { stack: string[]; gas: string }> = {
    'func-supplier': { stack: ['254'], gas: '3406' },
    'func-borrower': { stack: ['-1'], gas: '3406' },
    'func-missing': { stack: ['0'], gas: '3408' },
    'func-supply-round': { stack: ['317'], gas: '4545' },
    'func-borrow-round': { stack: ['-2'], gas: '4651' },
    'func-totals': { stack: ['254', '1'], gas: '4126' },
    'tolk-supplier': { stack: ['254'], gas: '3263' },
    'tolk-borrower': { stack: ['-1'], gas: '3263' },
    'tolk-missing': { stack: ['0'], gas: '3265' },
    'tolk-supply-round': { stack: ['317'], gas: '3549' },
    'tolk-borrow-round': { stack: ['-2'], gas: '3665' },
    'tolk-totals': { stack: ['254', '1'], gas: '3081' }
}

const halted = (candidate: Candidate) => {
    if (candidate.outcome.kind !== 'halt') assert.fail(candidate.input.case + ' did not halt')
    return candidate.outcome
}
const idOf = (candidate: Candidate, index: number) => {
    const instruction = candidate.trace.events[index]?.instruction
    return typeof instruction === 'string' ? instruction : instruction?.id
}

test('all pinned getter runs match exact results and gas from the captured calls', () => {
    assert.equal(candidates.length, 12)
    assert.deepEqual(new Set(candidates.map(({ input }) => input.case)), new Set(Object.keys(expected)))
    for (const [index, candidate] of candidates.entries()) {
        const outcome = halted(candidate)
        const expectedRun = expected[candidate.input.case]!
        const acton = examples[index]!.acton
        assert.deepEqual(outcome.stack, expectedRun.stack, candidate.input.case)
        assert.equal(outcome.gasConsumed, expectedRun.gas, candidate.input.case)
        assert.deepEqual(outcome.stack, acton.stack, candidate.input.case + ' Acton stack')
        assert.equal(outcome.gasConsumed, acton.gasConsumed, candidate.input.case + ' Acton gas')
        assert.equal(outcome.exitCode, 0)
        assert.equal(outcome.vmRaw, -1)
        assert.equal(outcome.committed, true)
        assert.equal(candidate.trace.states.length, candidate.trace.events.length + 1)
        assert.ok(candidate.trace.events.some(({ instruction }) => instruction === 'return'))
        assert.equal(candidate.trace.events.at(-1)?.instruction, 'halt')
    }
})

test('dispatcher, helper, dictionary presence and rounding paths are represented in the traces', () => {
    for (const candidate of candidates) {
        const dispatcherIndex = candidate.trace.events.findIndex(
            ({ instruction, lookup }) =>
                typeof instruction !== 'string' &&
                instruction.id === 'DICTIGETJMPZ' &&
                lookup?.key === String(candidate.input.methodId)
        )
        assert.notEqual(dispatcherIndex, -1, candidate.input.case + ' dispatcher lookup')
        const dispatcher = candidate.trace.events[dispatcherIndex]!
        assert.ok(dispatcher.lookup?.leaf, candidate.input.case + ' method is present')
        assert.deepEqual(candidate.trace.states[dispatcherIndex + 1]?.pc, dispatcher.lookup?.leaf)

        const dictionary = candidate.trace.events.find(
            ({ instruction, lookup }) =>
                typeof instruction !== 'string' && instruction.id === 'DICTUGET' && lookup !== null
        )
        assert.ok(dictionary?.lookup, candidate.input.case + ' account dictionary lookup')
        assert.equal(dictionary.lookup.key, candidate.input.args[0])
        assert.equal(dictionary.lookup.width, 256)
        assert.equal(dictionary.lookup.leaf !== null, candidate.input.case.endsWith('-missing') === false)

        if (!candidate.input.method.includes('total'))
            assert.ok(candidate.trace.events.some((event) => idOf(candidate, event.index) === 'CALLDICT'))
    }

    for (const build of ['func', 'tolk']) {
        const missing = candidates.find(({ input }) => input.case === build + '-missing')!
        assert.deepEqual(halted(missing).stack, ['0'])
        const supply = candidates.find(({ input }) => input.case === build + '-supply-round')!
        const borrow = candidates.find(({ input }) => input.case === build + '-borrow-round')!
        assert.ok(supply.trace.events.some((event) => idOf(supply, event.index) === 'MULDIV'))
        assert.ok(borrow.trace.events.some((event) => idOf(borrow, event.index) === 'MULDIVC'))
    }
})

test('repeated paths pay the shared-load charge after their cells have been loaded', () => {
    const candidate = candidates.find(({ input }) => input.case === 'func-supplier')!
    const repeated = candidate.trace.events.find(
        (event) =>
            event.lookup !== null &&
            event.lookup.path.length >
                candidate.trace.states[event.index + 1]!.loaded.length -
                    candidate.trace.states[event.index]!.loaded.length
    )
    assert.ok(repeated?.lookup)
    const before = candidate.trace.states[repeated.index]!.loaded.length
    const after = candidate.trace.states[repeated.index + 1]!.loaded.length
    const newLoads = after - before
    const cachedLoads = repeated.lookup.path.length - newLoads
    assert.ok(cachedLoads > 0)
    if (typeof repeated.instruction === 'string') assert.fail('Expected a decoded dictionary instruction')
    assert.equal(repeated.charge, 10 + repeated.instruction.costBits + newLoads * 100 + cachedLoads * 25)
    const names = heap(candidate.input).representatives
    assert.ok(candidate.trace.states.at(-1)!.loaded.every((cell) => names.get(cell) === cell))
})

test('all 530 positive fuel cutoffs are exact prefixes and fuel equal to length halts', () => {
    let count = 0
    for (const full of candidates) {
        const length = full.trace.events.length
        const h = heap(full.input)
        for (let fuel = 1; fuel < length; fuel++) {
            count++
            const partial = execute({ ...full.input, fuel }, h)
            assert.equal(partial.outcome.kind, 'cutoff', full.input.case + ' fuel ' + fuel)
            if (partial.outcome.kind !== 'cutoff') continue
            assert.equal(partial.outcome.steps, fuel)
            assert.deepEqual(partial.trace.events, full.trace.events.slice(0, fuel))
            assert.deepEqual(partial.trace.states, full.trace.states.slice(0, fuel + 1))
            assert.deepEqual(partial.outcome.pc, full.trace.states[fuel]!.pc)
        }
        const exact = execute({ ...full.input, fuel: length })
        assert.deepEqual(halted(exact).stack, halted(full).stack, full.input.case)
        assert.equal(halted(exact).gasConsumed, halted(full).gasConsumed, full.input.case)
        assert.deepEqual(exact.trace.events, full.trace.events)
        assert.deepEqual(exact.trace.states, full.trace.states)
    }
    assert.equal(count, 530)
})

test('execution preserves malformed BoC and unsupported exotic-cell boundaries', () => {
    const input = candidates[0]!.input
    assert.throws(() => execute({ ...input, codeBocHex: '00' }), { code: 'INVALID_REQUEST' })

    const exotic = Buffer.from(input.codeBocHex, 'hex')
    const width = exotic[4]! & 7
    const offsetWidth = exotic[5]!
    const firstCell = 6 + 4 * width + offsetWidth
    exotic[firstCell]! |= 8
    assert.throws(() => execute({ ...input, codeBocHex: exotic.toString('hex') }), {
        code: 'UNSUPPORTED_PROFILE'
    })
})

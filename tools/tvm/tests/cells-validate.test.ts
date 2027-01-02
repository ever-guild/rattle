import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execute } from '../lib/cells/machine.ts'
import { encodeBoc } from '../lib/cells/boc.ts'
import { Failure } from '../lib/data.ts'
import { validateLean, validateOutcome, validateRequest, validateTrace } from '../lib/cells/validate.ts'

const req = (hex = encodeBoc([{ bits: '', refs: [] }]), fuel = 8) => ({
    schema: 'tvm.cells-request.v1',
    case: 'validator-test',
    profile: 'cp0-cells-v1',
    globalVersion: 19,
    environment: 'oracle60-v1',
    codeBocHex: hex,
    stack: [{ int: '0' }],
    gasLimit: '1000',
    fuel
})
const rejects = (fn: () => unknown, code: string, status: number) =>
    assert.throws(
        fn,
        (error: unknown) => error instanceof Failure && error.code === code && error.status === status
    )

test('validates T4 request bounds, integer domain, and preserves BoC profile failures', () => {
    assert.deepEqual(validateRequest(req()), req())
    rejects(() => validateRequest({ ...req(), unexpected: true }), 'INVALID_REQUEST', 2)
    rejects(() => validateRequest({ ...req(), stack: [{ int: '01' }] }), 'INVALID_REQUEST', 2)
    rejects(() => validateRequest({ ...req(), stack: [{ int: String(1n << 256n) }] }), 'INVALID_REQUEST', 2)
    rejects(() => validateRequest({ ...req(), gasLimit: '9223372036854775808' }), 'INVALID_REQUEST', 2)
    rejects(() => validateRequest(req('b5ee9c72010101010002000800')), 'UNSUPPORTED_PROFILE', 2)
})

test('accepts and returns actual machine traces and outcomes, including cutoff', () => {
    const halted = execute(validateRequest(req()))
    assert.equal(validateTrace(halted.trace), halted.trace)
    assert.equal(validateOutcome(halted.outcome), halted.outcome)

    const cutoff = execute(validateRequest(req(encodeBoc([{ bits: '01110000', refs: [] }]), 1)))
    assert.equal(cutoff.outcome.kind, 'cutoff')
    assert.equal(validateTrace(cutoff.trace), cutoff.trace)
    assert.equal(validateOutcome(cutoff.outcome), cutoff.outcome)
    rejects(() => validateTrace({ ...halted.trace, extra: true }), 'INCOMPLETE_EVIDENCE', 5)
    rejects(() => validateOutcome({ ...halted.outcome, extra: true }), 'INCOMPLETE_EVIDENCE', 5)
})

test('validates Lean reference halt and cutoff records and rejects malformed tags', () => {
    const boc = encodeBoc([{ bits: '', refs: [] }])
    const halt = {
        steps: 2,
        observation: {
            schema: 'tvm.cells-lean.v1',
            kind: 'halt',
            vmRaw: -1,
            exitCode: 0,
            gasConsumed: '5',
            gasRemaining: '995',
            stackCells: [boc],
            stack: [
                { int: '0' },
                { null: true },
                { nan: true },
                { cell: 0 },
                { slice: 0 },
                { builder: 0 },
                { tuple: [{ int: '42' }] }
            ],
            committed: true,
            liveC4: boc,
            liveC5: boc,
            committedState: { c4: boc, c5: boc }
        }
    }
    assert.equal(validateLean(halt), halt)
    const cutoff = { steps: 8, kind: 'cutoff' }
    assert.equal(validateLean(cutoff), cutoff)
    rejects(() => validateLean({ ...halt, extra: true }), 'INCOMPLETE_EVIDENCE', 5)
    rejects(
        () => validateLean({ ...halt, observation: { ...halt.observation, stack: [{ cont: boc }] } }),
        'INCOMPLETE_EVIDENCE',
        5
    )
})

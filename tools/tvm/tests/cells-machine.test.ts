import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeBoc, type Cell } from '../lib/cells/boc.ts'
import { execute } from '../lib/cells/machine.ts'
import { Failure } from '../lib/data.ts'
import type { Candidate, Observation, Request, Stop } from '../lib/cells/types.ts'

const bits = (hex: string) =>
    [...Buffer.from(hex, 'hex')].map((byte) => byte.toString(2).padStart(8, '0')).join('')
const cell = (hex = '', refs: number[] = []): Cell => ({ bits: bits(hex), refs })
const raw = (value = '', refs: number[] = []): Cell => ({ bits: value, refs })
const req = (rows: Cell[], stack: Request['stack'] = [], gasLimit = '1000000', fuel = 512): Request => ({
    schema: 'tvm.cells-request.v1',
    case: 'machine',
    profile: 'cp0-cells-v1',
    globalVersion: 19,
    environment: 'oracle60-v1',
    codeBocHex: encodeBoc(rows),
    stack,
    gasLimit,
    fuel
})
const halted = (candidate: Candidate): Observation => {
    assert.equal(candidate.outcome.kind, 'halt')
    return candidate.outcome as Observation
}
const stopped = (candidate: Candidate): Stop => {
    assert.notEqual(candidate.outcome.kind, 'halt')
    return candidate.outcome as Stop
}
const int = (value: number | bigint) => ({ int: String(value) })
const slice = (cellId: number, bit = 0, ref = 0) => ({ slice: { cell: cellId, bit, ref } })

test('loads cell refs in order, charges first and repeated loads, and interns equal physical aliases', () => {
    // PUSHREFSLICE x2 loads the same physical cell at 100 then 25 gas.
    const repeated = halted(execute(req([cell('8989', [1, 1]), raw('101')])))
    assert.equal(repeated.gasConsumed, '166') // 18 + 100 + 18 + 25 + implicit RET 5
    assert.deepEqual(repeated.stack, [slice(1), slice(1)])

    // Two distinct BoC rows with equal structure map to one runtime cell ID.
    const aliases = halted(execute(req([cell('8888', [1, 2]), raw('101'), raw('101')])))
    assert.equal(aliases.gasConsumed, '41') // two PUSHREFs at 18, then RET at 5
    assert.deepEqual(aliases.stack, [{ cell: 1 }, { cell: 1 }])
    assert.equal(aliases.cells.filter((row) => row.bits === '101').length, 1)
})

test('preserves four distinct refs in order, then faults on the absent fifth ref', () => {
    const payload = cell('d4d4d4d4', [2, 3, 4, 5])
    // This execution consumes ref #4 successfully; four referenced leaf cells are all distinct.
    const fourth = halted(
        execute(req([cell('89d4d4d4d4', [1]), payload, raw('1'), raw('0'), raw('01'), raw('10')]))
    )
    assert.equal(fourth.gasConsumed, '195')
    const orderedIds = fourth.stack
        .filter((value): value is { cell: number } => 'cell' in value)
        .map(({ cell }) => cell)
    assert.deepEqual(orderedIds, [4, 3, 2, 1])
    assert.equal(new Set(orderedIds).size, 4)
    assert.deepEqual(fourth.stack.at(-1), slice(5, 0, 4))

    // The following fifth LDREF has no ref at cursor 4 and raises VM error 9.
    const fifth = halted(
        execute(req([cell('89d4d4d4d4d4', [1]), payload, raw('1'), raw('0'), raw('01'), raw('10')]))
    )
    assert.equal(fifth.exitCode, 9)
    assert.equal(fifth.gasConsumed, '258') // 18 + 100 + four successful LDREFs + failing LDREF + 50 transfer
    assert.deepEqual(fifth.stack, [int(0)]) // excQuit consumes the code and leaves the zero prefix
    assert.equal(fifth.vmRaw, -10)
})

test('loads and counts all 1023 slice bits, and reports base-gas exhaustion before execution', () => {
    const widest = '0'.repeat(1023)
    const full = halted(execute(req([cell('8989d74b', [1, 1]), raw(widest)])))
    assert.equal(full.gasConsumed, '192') // two distinct refs: first load 100, second repeat 25; SBITREFS 26; return 5
    assert.deepEqual(full.stack, [slice(1), int(1023), int(0)])

    const exhausted = halted(execute(req([cell('71')], [], '5')))
    assert.equal(exhausted.exitCode, -14)
    assert.equal(exhausted.vmRaw, 13)
    assert.equal(exhausted.gasConsumed, '18')
    assert.deepEqual(exhausted.stack, [int(18)])
})

test('STSLICE reports ref-capacity overflow after four stored refs', () => {
    const code = cell(
        ['88', '20', '20', '20', 'c8', 'cc', 'cc', 'cc', 'cc', '20', 'c9', 'd0', '01', 'ce'].join(''),
        [1]
    )
    const rows = [code, cell('', [2]), cell('')]
    const result = halted(execute(req(rows)))
    assert.equal(result.exitCode, 8)
    assert.equal(result.gasConsumed, '902') // decoded charges 252, ENDC 500, CTOS load 100, exception transfer 50
    assert.deepEqual(result.stack, [int(0)])
})

test('nested EXECUTE returns to its caller, CALLXARGS_1 keeps only the declared result count', () => {
    const nested = halted(execute(req([cell('8ad8', [1]), cell('8ad8', [2]), cell('71')])))
    assert.equal(nested.exitCode, 0)
    assert.equal(nested.gasConsumed, '305')
    assert.deepEqual(nested.stack, [int(1)])

    const cut = halted(execute(req([cell('8ada20', [1]), cell('71db30')], [int(99), int(10), int(20)])))
    assert.equal(cut.exitCode, 0)
    assert.equal(cut.gasConsumed, '193')
    assert.deepEqual(cut.stack, [int(99)])
})

test('SAVECTR c4 restores its saved value; POPCTR, PUSHCTR and RETALT preserve it', () => {
    const result = halted(
        execute(
            req([
                cell('88ed548a d8ed44db31'.replaceAll(' ', ''), [2, 1]),
                cell('eda488ed54db30', [3]),
                raw('1'),
                raw('0')
            ])
        )
    )
    assert.equal(result.exitCode, 1)
    assert.equal(result.gasConsumed, '328')
    assert.equal(result.liveC4, 2)
    assert.deepEqual(result.stack, [{ cell: 2 }])
})

test('TRY catches an exception, restores outer c2, and leaves uncaught exceptions observable', () => {
    // Outer TRY calls target 1 with handler 2. That target installs inner handler 3
    // and target 4; target 4 throws 7, handler 3 throws 8, and restored outer c2 catches 8.
    const caught = halted(
        execute(
            req([
                cell('8a8af2ff', [1, 2]),
                cell('8a8af2ff', [4, 3]),
                cell('71db30'),
                cell('f208'),
                cell('f207')
            ])
        )
    )
    assert.equal(caught.exitCode, 0)
    assert.equal(caught.gasConsumed, '725')
    assert.deepEqual(caught.stack, [int(0), int(8), int(1)])

    const unhandled = halted(execute(req([cell('f208')])))
    assert.equal(unhandled.exitCode, 8)
    assert.equal(unhandled.gasConsumed, '76') // throw instruction 26, transfer 50
    assert.deepEqual(unhandled.stack, [int(0)])
})

test('tuple empty, ordered selection, bounds and type errors follow operation precedence', () => {
    const empty = halted(execute(req([cell('6f006f20')])))
    assert.equal(empty.gasConsumed, '57')
    assert.deepEqual(empty.stack, [])

    const ordered = halted(execute(req([cell('6f036f23')], [int(1), int(2), int(3)])))
    assert.equal(ordered.gasConsumed, '63')
    assert.deepEqual(ordered.stack, [int(1), int(2), int(3)])

    const final = halted(execute(req([cell('6f036f12')], [int(1), int(2), int(3)])))
    assert.equal(final.gasConsumed, '60')
    assert.deepEqual(final.stack, [int(3)])

    const missing = halted(execute(req([cell('6f036f13')], [int(1), int(2), int(3)])))
    assert.equal(missing.exitCode, 5)
    assert.deepEqual(missing.stack, [int(0)])

    const wrongType = halted(execute(req([cell('6f10')], [int(4)])))
    assert.equal(wrongType.exitCode, 7)
    assert.deepEqual(wrongType.stack, [int(0)])
})

test('implicit JMPREF, fuel cutoff, unsupported opcode and invalid envelope remain distinct', () => {
    const jumpCandidate = execute(req([cell('', [1]), cell('71')]))
    const jump = halted(jumpCandidate)
    assert.equal(jump.gasConsumed, '133') // JMPREF 10 + first cell load 100 + PUSHINT 18 + RET 5
    assert.deepEqual(jump.stack, [int(1)])
    assert.equal(jumpCandidate.trace.events[0]!.kind, 'implicit-jmpref')

    const cutoff = stopped(execute(req([cell('7171')], [], '100', 1)))
    assert.equal(cutoff.kind, 'cutoff')
    assert.equal(cutoff.stage, 'fuel')
    assert.equal(cutoff.steps, 1)

    const unsupported = stopped(execute(req([cell('00')])))
    assert.equal(unsupported.kind, 'unsupported')
    assert.equal(unsupported.stage, 'decode')

    assert.throws(
        () => execute({ ...req([cell('71')]), codeBocHex: '00' }),
        (error: unknown) => error instanceof Failure && error.code === 'INVALID_REQUEST'
    )
})

test('COMMIT freezes c4 and c5 before a later unhandled failure', () => {
    const committed = halted(execute(req([cell('88ed54f80f88ed54f208', [1, 2]), raw('1'), raw('0')])))
    assert.equal(committed.exitCode, 8)
    assert.equal(committed.gasConsumed, '190') // (PUSHREF 18 + POPCTR 26) twice, COMMIT 26, THROW_SHORT 26, transfer 50
    assert.equal(committed.commits, 1)
    assert.equal(committed.committed, true)
    assert.deepEqual(committed.committedState, { c4: 2, c5: 0 })
    assert.equal(committed.liveC4, 1)
})

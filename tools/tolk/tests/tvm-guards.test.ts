import { Ajv2020 } from 'ajv/dist/2020.js'
import reportSchema from '../schemas/report.schema.json' with { type: 'json' }
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { save, digest } from '../src/proof.ts'
import { readFrames } from '../src/tvm-steps.ts'
import { branchCoverage, compareGuards, type DeclaredGuard } from '../src/tvm-guards.ts'
import type { Step } from '../src/tvm-steps.ts'
import { branchFixture } from './trace-fixture.ts'

function traceFixture(t: TestContext, contract?: string) {
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    const { root, spec, emulator, entry } = branchFixture(t, contract)
    const codeVersion = spec.account.code.hash
    const input = {
        schema: 1,
        profile: 'ton-trace-v1',
        emulator,
        limit: 100,
        cases: [spec],
        sources: { [codeVersion]: entry }
    }
    function trace(extra: object, status = 0) {
        save(join(root, 'trace.json'), { ...input, ...extra })
        const r = spawnSync(
            process.execPath,
            [resolve('src/cli.ts'), 'snapshot', 'trace', '--manifest', 'trace.json', '--json'],
            { cwd: root, encoding: 'utf8', maxBuffer: 4 << 20 }
        )
        const report = JSON.parse(r.stdout)
        assert.equal(r.status, status, r.stderr + JSON.stringify(report.error))
        assert.equal(Boolean(valid(report)), true, JSON.stringify(valid.errors))
        return report
    }
    return { trace, spec, codeVersion, root, valid }
}

test('The first guard distinguishes two rejections with the same exit and unchanged state', (t) => {
    const { trace, spec, codeVersion, root, valid } = traceFixture(t)
    const observed = trace({})
    for (const field of ['bindings', 'versionSelection', 'crossVersion']) {
        assert.equal(valid({ ...observed, [field]: {} }), false, field)
    }
    const program = observed.programs[codeVersion]
    const artifact = join(root, program.artifact)
    assert.equal(digest(artifact), program.sha256)
    assert.ok(JSON.parse(readFileSync(artifact, 'utf8')).sourceMap)
    const guards = program.instructions.filter((i: Step) => i.opcode === 'THROWIFNOT')
    assert.equal(guards.length, 2)
    const guard = (i: number, branch: DeclaredGuard['branch']) => ({
        id: i ? 'limit' : 'amount',
        bitOffset: guards[i].bitOffset,
        codeCellHash: guards[i].codeCellHash,
        branch
    })
    const first = {
        case: spec.id,
        message: 1,
        codeVersion,
        exit: 409,
        guards: [guard(0, 'taken'), guard(1, 'unreached')]
    }
    const second = { ...first, message: 2, guards: [guard(0, 'not-taken'), guard(1, 'taken')] }
    const good = trace({ paths: [first, second] })
    assert.equal(good.traceCheck, 'matched')
    const [a, b, c, d] = good.coverage.branch.observations
    const missing = (index: number) => {
        const trace = structuredClone(b.trace)
        const decision = trace.steps.find((s: Step) => s.bitOffset === guards[index].bitOffset && s.branch)
        assert.ok(decision?.instructionId)
        delete decision.branch
        return trace
    }
    const earlier = compareGuards(first, missing(1), 409)
    assert.equal(earlier.status, 'mismatch')
    assert.ok('firstDifference' in earlier)
    assert.equal(earlier.firstDifference.actual?.id, 'amount')
    assert.deepEqual(earlier.unknown, ['limit'])
    assert.equal(compareGuards(second, missing(1), 409).status, 'unknown')
    const blocked = compareGuards(first, missing(0), 409)
    assert.equal(blocked.status, 'unknown')
    assert.deepEqual(blocked.decisions, [])
    assert.deepEqual(blocked.unknown, ['amount', 'limit'])
    for (const row of [a, b]) {
        assert.equal(row.exit, 409)
        assert.equal(row.pre, row.post)
        assert.equal(row.comparison.status, 'matched')
    }
    assert.deepEqual(a.comparison.unreached, ['limit'])
    assert.equal(b.comparison.decisions[1].previous.opcode, 'GTINT 7')
    assert.equal(c.trace.complete, true)
    const steps: Step[] = c.trace.steps
    const jump = steps.find((s) => s.opcode === 'IFELSE')!
    const add = steps[jump.executionIndex + 1]
    assert.equal(add.opcode, 'ADD')
    assert.equal(add.codeCellHash, jump.codeCellHash)
    assert.ok(add.bitOffset < jump.bitOffset)
    assert.equal(add.transaction, c.transaction)
    assert.equal(add.continuationPath.length, 1)
    assert.equal(add.instructionLength, 8)
    const load = steps.find((s) => s.opcode === 'PLDU 32')!
    assert.equal(load.loaded?.value.value, '42')
    assert.deepEqual(load.loaded?.value.origin, {
        register: 'c4',
        refPath: [0],
        bitOffset: 0,
        refOffset: 0,
        bitWidth: 32
    })
    assert.equal(steps[0].stack[0].origin, 'unknown')
    const write = steps.find((s) => s.opcode === 'POP c4')!.registerWrites[0].value
    assert.ok(write !== 'unknown' && write.type === 'cell')
    assert.ok(d.trace.steps.some((s: Step) => s.opcode === 'SUBR'))
    const counts = good.branchCoverage[codeVersion]
    assert.equal(counts.complete, 4)
    assert.ok(counts.executions > counts.distinctBranches)
    const reversed = { ...first, guards: [guard(1, 'taken'), guard(0, 'unreached')] }
    const failed = trace({ paths: [reversed] }, 4)
    const mismatch = failed.coverage.branch.observations[0].comparison
    assert.equal(failed.error.code, 'BRANCH_MISMATCH')
    assert.equal(mismatch.exitMatches, true)
    assert.equal(mismatch.firstDifference.expected.id, 'limit')
    assert.equal(mismatch.firstDifference.actual.id, 'amount')
    assert.equal(mismatch.firstDifference.actual.previous.operands[0].value, '1')
    const partial = trace({ limit: 8, paths: [first] }, 5)
    const row = partial.coverage.branch.observations[0]
    assert.equal(row.comparison.status, 'unknown')
    assert.equal(row.trace.suffixMissing, true)
    assert.equal(row.trace.steps.at(-1).executionIndex, 7)
    assert.equal(partial.branchCoverage[codeVersion].complete, 0)
    assert.equal(partial.branchCoverage[codeVersion].executions, 0)
    const split = branchCoverage([
        { codeVersion, trace: a.trace },
        { codeVersion: 'different', trace: row.trace }
    ])
    assert.equal(split[codeVersion].complete, 1)
    assert.equal(split.different.incomplete, 1)
})

test('A partial log never supplies a decision from a relative stack without its base', () => {
    assert.equal(readFrames('rel stack: [ =1 ]', 10).prefix, true)
    assert.equal(readFrames('stack: [ 1 ]\nrel stack: [ ~3:2 ]', 10).suffix, true)
    assert.equal(
        readFrames('stack: [ 1 ]\ncode cell hash: ' + 'a'.repeat(64) + ' offset: 0\nexecute DUP', 10).suffix,
        true
    )
})

test('Nested tuples occupy one slot in full and relative stacks', () => {
    const frame = (stack: string) =>
        stack + '\ncode cell hash: ' + 'a'.repeat(64) + ' offset: 0\nexecute DUP\ngas remaining: 7\n'
    const first = frame('stack: [ [ 1 [ 2 3 ] ] 5 ]')
    const second = frame('rel stack: [ ~0:[ 4 [ ] ] =1 +[ [ 7 ] 8 ] ]')
    const log = readFrames(first + second + frame('rel stack: [ =1 -1 =1 ]'), 3)
    assert.equal(log.suffix, false)
    assert.deepEqual(
        log.frames.map((f) => f.stack.map((op) => op.value)),
        [
            ['[ 1 [ 2 3 ] ]', '5'],
            ['[ 4 [ ] ]', '5', '[ [ 7 ] 8 ]'],
            ['[ 4 [ ] ]', '[ [ 7 ] 8 ]']
        ]
    )
    for (const edit of ['rel stack: [ =2 +[ 2 ]', 'rel stack: [ =2 +[ 3 ] ] ]']) {
        const partial = readFrames(first + frame(edit), 2)
        assert.equal(partial.suffix, true)
        assert.equal(partial.frames.length, 1)
    }
})

test('Reading the original balance leaves one tuple on the stack', (t) => {
    const { trace, spec } = traceFixture(t, 'contracts/Balance.tolk')
    spec.messages = spec.messages.slice(0, 1)
    const row = trace({}).coverage.branch.observations[0]
    assert.equal(row.exit, 0)
    assert.equal(row.trace.complete, true)
    assert.equal(row.trace.steps.length, row.vmSteps)
    const stack = row.trace.steps.find((s: Step) => s.opcode === 'BALANCE')
    assert.ok(stack)
    const tuple = row.trace.steps[stack.executionIndex + 1].stack.at(-1)
    assert.deepEqual(tuple, { type: 'unknown', value: '[ 1100000000 ]', origin: 'unknown' })
    const guard = row.trace.steps.find((s: Step) => s.opcode === 'THROWIFNOT 77')
    assert.equal(guard.branch, 'not-taken')
})

test('Running out of gas before the opcode or its gas record leaves the trace incomplete', (t) => {
    const { trace, spec, codeVersion } = traceFixture(t, 'contracts/Balance.tolk')
    spec.messages = spec.messages.slice(0, 2)
    spec.messages[0].value = '20000'
    spec.messages[1].value = '30000'
    const report = trace({}, 5)
    assert.equal(report.error.code, 'TRACE_INCOMPLETE')
    const rows = report.coverage.branch.observations
    assert.equal(rows.length, 2)
    for (const row of rows) {
        assert.equal(row.exit, -14)
        assert.equal(row.trace.complete, false)
        assert.equal(row.trace.suffixMissing, true)
        assert.equal(row.trace.stoppingPoint, 'out of gas before a complete instruction record')
        assert.equal(row.trace.steps.length + 2, row.vmSteps)
        assert.equal(row.trace.exceptionSteps, 0)
    }
    assert.equal(report.branchCoverage[codeVersion].incomplete, 2)
    assert.equal(report.branchCoverage[codeVersion].executions, 0)
})

test('Each visit to a loop guard has its own decision and position in the path', (t) => {
    const { trace, spec, codeVersion } = traceFixture(t, 'contracts/Loop.tolk')
    spec.messages = spec.messages.slice(3)
    const run = trace({}).coverage.branch.observations[0]
    const visits: Step[] = run.trace.steps.filter((s: Step) => s.opcode === 'THROWIFNOT 409')
    assert.equal(visits.length, 3)
    assert.equal(new Set(visits.map((s) => s.instructionId)).size, 1)
    const guards: DeclaredGuard[] = visits.map(({ codeCellHash, bitOffset }, i) => ({
        id: 'loop-' + i,
        codeCellHash,
        bitOffset,
        branch: 'not-taken'
    }))
    const path = { case: spec.id, message: 1, codeVersion, exit: 0, guards }
    const good = trace({ paths: [path] }).coverage.branch.observations[0].comparison
    assert.equal(good.status, 'matched')
    assert.deepEqual(
        good.decisions.map((d: { id: string }) => d.id),
        guards.map((g) => g.id)
    )
    assert.deepEqual(good.unreached, [])

    const short = compareGuards({ ...path, guards: guards.slice(0, 2) }, run.trace, 0)
    assert.equal(short.status, 'mismatch')
    assert.equal(short.decisions[2].id, null)
    const partial = structuredClone(run.trace)
    delete partial.steps[visits[1].executionIndex].branch
    const unknown = compareGuards(path, partial, 0)
    assert.equal(unknown.status, 'unknown')
    assert.deepEqual(unknown.unknown, ['loop-1', 'loop-2'])
    guards[1].branch = 'taken'
    const failed = trace({ paths: [path] }, 4).coverage.branch.observations[0].comparison
    assert.equal(failed.firstDifference.index, 1)
    assert.equal(failed.firstDifference.actual.id, 'loop-1')
    guards[1].id = guards[0].id
    assert.equal(trace({ paths: [path] }, 2).error.code, 'GUARD_PATH')
})

test('A terminal fault and a caught fault keep the guard and both IFJMP outcomes', (t) => {
    const { trace, spec, codeVersion } = traceFixture(t, 'contracts/Exceptions.tolk')
    spec.messages = spec.messages.slice(0, 3)
    const report = trace({})
    const [rejected, terminal, caught] = report.coverage.branch.observations
    assert.equal(rejected.exit, 409)
    assert.equal(rejected.trace.steps.at(-1).exception, 409)
    assert.equal(rejected.trace.exceptionSteps, 0)
    assert.equal(rejected.trace.steps.length, rejected.vmSteps)
    assert.equal(terminal.exit, 9)
    assert.equal(terminal.trace.steps.at(-1).exception, 9)
    assert.equal(caught.exit, 0)
    assert.equal(caught.trace.steps.at(-1).opcode, 'implicit RET')
    assert.ok(caught.trace.steps.some((step: Step) => step.opcode === 'POP c4'))
    for (const row of [terminal, caught]) {
        assert.equal(row.trace.complete, true)
        const fault = row.trace.steps.find((step: Step) => step.exception === 9)
        assert.equal(fault.opcode, 'PLDU 200')
        assert.equal(fault.gasRemaining, null)
        assert.equal(fault.loaded, undefined)
        assert.equal(row.trace.exceptionSteps, 1)
        assert.equal(row.trace.steps.length + row.trace.exceptionSteps, row.vmSteps)
    }
    const guard = (opcode: string, branch: DeclaredGuard['branch']) => {
        const { codeCellHash, bitOffset } = terminal.trace.steps.find((s: Step) => s.opcode === opcode)
        return { id: opcode, codeCellHash, bitOffset, branch }
    }
    const check = guard('THROWIFNOT 409', 'not-taken')
    const jump = guard('IFJMP', 'taken')
    const key = jump.codeCellHash + ':' + jump.bitOffset
    assert.equal(report.branchCoverage[codeVersion].branches[key + ':taken'], 1)
    assert.equal(report.branchCoverage[codeVersion].branches[key + ':not-taken'], 1)
    const first = { case: spec.id, message: 2, codeVersion, exit: 9, guards: [check, jump] }
    const second = { ...first, message: 3, exit: 0, guards: [check, { ...jump, branch: 'not-taken' }] }
    assert.equal(trace({ paths: [first, second] }).traceCheck, 'matched')
    const short = trace({ limit: terminal.vmSteps - 1, paths: [first] }, 5)
    assert.equal(short.coverage.branch.observations[1].trace.suffixMissing, true)
})

test('The exception line alone cannot complete a truncated instruction', () => {
    const log =
        'stack: [ 1 ]\ncode cell hash: ' +
        'a'.repeat(64) +
        ' offset: 0\nexecute PLDU 200\n' +
        'handling exception code 9: cell underflow\n'
    assert.equal(readFrames(log, 5).suffix, true)
    assert.equal(
        readFrames(log + 'default exception handler, terminating vm with exit code 8', 5).suffix,
        true
    )
    const explicit = log.replace('PLDU 200', 'THROW 9').replace('cell underflow', 'custom THROW')
    assert.equal(
        readFrames(explicit + 'default exception handler, terminating vm with exit code 9', 5).suffix,
        true
    )
})

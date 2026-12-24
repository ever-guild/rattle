import { Ajv2020 } from 'ajv/dist/2020.js'
import reportSchema from '../schemas/report.schema.json' with { type: 'json' }
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { save, digest } from '../src/proof.ts'
import { readFrames } from '../src/tvm-steps.ts'
import { branchCoverage, compareGuards, type DeclaredGuard } from '../src/tvm-guards.ts'
import type { Step } from '../src/tvm-steps.ts'
import { branchFixture } from './trace-fixture.ts'

test('The first guard distinguishes two rejections with the same exit and unchanged state', (t) => {
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    const { root, spec, emulator, entry } = branchFixture(t)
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

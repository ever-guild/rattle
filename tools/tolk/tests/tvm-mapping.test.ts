import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { save } from '../src/proof.ts'
import type { Instruction } from '../src/tvm-mapping.ts'
import type { Step } from '../src/tvm-steps.ts'
import { buildProgram, mapTvm, sourceToInstructions } from '../src/tvm-mapping.ts'
import { branchFixture } from './trace-fixture.ts'

test('Follow both sides of a Tolk expression and retain all incoming producers', (t) => {
    const { root, entry, code } = branchFixture(t)
    const build = buildProgram(root, code, entry)
    const mapped = mapTvm(build, root)
    assert.equal(mapped.status, 'compiler-map')
    assert.match(build.fift!, /MARK_LOC/)
    const fromSource = sourceToInstructions(mapped.instructions, entry, 8)
    assert.deepEqual(
        fromSource.map((i) => i.opcode),
        ['GTINT', 'THROWIFNOT']
    )
    const guard = fromSource[1]
    assert.equal(guard.bitOffset, 104)
    assert.equal(guard.instructionLength, 24)
    assert.equal(guard.source[0].line, 8)
    assert.ok(guard.slots?.length)
    assert.equal(guard.operands[0], '409')
    const joinBlock = mapped.blocks.find((b) => b.incomingValues.length)!
    assert.deepEqual(
        joinBlock.incomingValues.map((id) => mapped.instructions.find((x) => x.id === id)?.opcode),
        ['ADD', 'SUBR']
    )
    assert.equal(mapped.blocks.filter((b) => b.successors.includes(joinBlock.id)).length, 2)
    assert.equal(mapped.translation, 'not-verified')
    const without = mapTvm(buildProgram(root, code), root)
    assert.equal(without.status, 'unavailable')
    assert.notEqual(without.buildId, mapped.buildId)
    assert.deepEqual(without.instructions.find((i) => i.id === guard.id)?.source, [])
    appendFileSync(join(root, entry), '\n')
    const stale = mapTvm(build, root)
    assert.equal(stale.status, 'stale')
    assert.deepEqual(sourceToInstructions(stale.instructions, entry, 8), [])
    assert.ok(stale.instructions.every((i) => !i.source.length && !i.marks.length))
})

test('Two calls to the same cell share one instruction and keep both executions', (t) => {
    const { root, entry, code, emulator, spec } = branchFixture(t, 'contracts/RepeatedInline.tolk')
    const codeVersion = code.hash().toString('hex')
    const changed = buildProgram(root, code)
    changed.disassembly.assembly = changed.disassembly.assembly.replace('INC', 'DEC')
    assert.throws(() => mapTvm(changed, root), /Conflicting instructions/)
    spec.messages = spec.messages.slice(0, 1)
    for (const sources of [undefined, { [codeVersion]: entry }]) {
        save(join(root, 'trace.json'), {
            schema: 1,
            profile: 'ton-trace-v1',
            limit: 100,
            emulator,
            cases: [spec],
            sources
        })
        const result = execFileSync(
            process.execPath,
            [resolve('src/cli.ts'), 'snapshot', 'trace', '--manifest', 'trace.json', '--json'],
            { cwd: root, encoding: 'utf8' }
        )
        const report = JSON.parse(result)
        const { instructions, blocks } = report.programs[codeVersion]
        const increments = instructions.filter((ins: Instruction) => ins.opcode === 'INC')
        assert.equal(increments.length, 1)
        const [inc] = increments
        assert.equal(inc.instructionLength, 8)
        assert.equal('occurrence' in inc, false)
        assert.equal('indent' in inc, false)
        assert.equal(inc.source.length > 0, !!sources)
        const block = blocks.find((b: { id: string }) => b.id === inc.block)
        assert.deepEqual(block.instructions, [inc.id])
        const { trace, vmSteps } = report.coverage.branch.observations[0]
        assert.equal(trace.complete, true)
        assert.equal(trace.steps.length, vmSteps)
        assert.equal(trace.steps.filter((step: Step) => step.instructionId === inc.id).length, 2)
    }
})

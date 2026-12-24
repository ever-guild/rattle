import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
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

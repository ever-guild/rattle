import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { add42 } from './tvm.mjs'
import { elaboration } from './read.mjs'

const raw = readFileSync(new URL('../../tvm-model/fixtures/cp0-arith-v1/add42.json', import.meta.url))

test('Check the program that adds 20 and 22', () => {
    const { source, evidence } = add42(raw)
    assert.equal(evidence.payloadHex, '80148016a0')
    assert.match(source, /^code = 128 ∷ 20 ∷ 128 ∷ 22 ∷ 160 ∷ \[\]$/m)
    assert.match(source, /^pub checked : Claim input code 5$/m)
})

test('Reject 21 + 21 even when the request and its literal would agree', () => {
    const changed = JSON.parse(raw)
    changed.codeBocHex = 'b5ee9c7201010101000700000a80158015a0'
    assert.throws(() => add42(Buffer.from(JSON.stringify(changed))), /Expected the reviewed add42 program/)
})

test('A repeated module cannot take the place of the consumer', () => {
    const admitted = '1 declaration(s) admitted, 0 rejected, 0 with holes'
    const log = [
        'src/P01.antt: ' + admitted,
        'src/Literal.antt: ' + admitted,
        'antt-project.json: 1 library checked together: 2 module(s), 2 declaration(s) admitted, 0 not, in 0.1 s'
    ].join('\n')
    const files = ['src/Literal.antt', 'src/P01.antt']
    assert.deepEqual(elaboration(log, files), { modules: 2, declarations: 2 })
    assert.throws(() => elaboration(log.replace('P01', 'Literal'), files), /Different AnTT source files/)
})

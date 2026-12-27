import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { add42, cp0 } from './tvm.mjs'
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

const fixture = name => readFileSync(new URL('../../tvm-model/fixtures/cp0-arith-v1/' + name + '.json', import.meta.url))
const vectors = fixture('vectors')
const mixed = fixture('mixed')

test('Require the complete CP0 listing and trace for each of the 280 programs', () => {
    const { files, sources, evidence, check } = cp0(raw, vectors, mixed)
    assert.equal(evidence.cases, 280)
    assert.equal(new Set(sources).size, 848)
    assert.equal(Object.keys(files).length, 843)
    assert.match(files.Listing, /^pub checked : Claim L.input L.code 5 3 expected listing$/m)
    for (let i = 0; i < 280; ++i) {
        assert.ok(files.Batch.includes('(R' + i + '.checked, T' + i + '.checked)'))
        for (const prefix of ['Literal', 'Listing', 'Trial']) assert.ok(files[prefix + i])
    }
    assert.throws(() => check([]), /Missing the CP0 batch statement/)
    const name = 'TvmConsumer.Batch.checked'
    assert.throws(() => check([{ name, text: JSON.stringify(name) + ' : "TvmConsumer.Trial0.Trace"' }]),
        /Missing or extra program/)
})

test('Reject a substituted vector or a shorter instruction corpus before running AnTT', () => {
    const fixed = JSON.parse(vectors)
    fixed[0].request = fixed[1].request
    assert.throws(() => cp0(raw, Buffer.from(JSON.stringify(fixed)), mixed), /Different TVM vectors/)
    const changed = JSON.parse(mixed)
    changed.programs.pop()
    assert.throws(() => cp0(raw, vectors, Buffer.from(JSON.stringify(changed))), /Mixed manifest differs/)
})

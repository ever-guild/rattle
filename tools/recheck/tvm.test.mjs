import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { conclusionType } from '../tvm/lib/conclusion.ts'
import { parse } from '../tvm/lib/data.ts'
import { programs } from '../tvm/lib/mixed.ts'
import { decode } from '../tvm/lib/profile.ts'
import { claimType } from '../tvm/lib/rules.ts'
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

test('Require the CP0 listing, trace, moves and outcome for each of the 280 programs', () => {
    const { files, sources, evidence, check } = cp0(raw, vectors, mixed)
    assert.equal(evidence.cases, 280)
    assert.equal(new Set(sources).size, 1418)
    assert.equal(Object.keys(files).length, 1404)
    assert.equal(evidence.fuel, 512)
    assert.equal(evidence.gasLimit, '1000000')
    assert.match(files.Execution, /^pub checked : /m)
    assert.match(files.Listing, /^pub checked : Claim L.input L.code 5 3 expected listing$/m)
    for (let i = 0; i < 280; ++i) {
        assert.ok(files.Batch.includes('(R' + i + '.checked, T' + i + '.checked, E' + i + '.checked, O' + i + '.checked)'))
        for (const prefix of ['Literal', 'Listing', 'Execution', 'Trial', 'Outcome']) assert.ok(files[prefix + i])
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

test('Reject a different budget or initial stack for the published example', () => {
    for (const edit of [{ gasLimit: '999999' }, { fuel: 511 }, { stack: [{ int: '1' }] }]) {
        const input = { ...JSON.parse(raw), ...edit }
        const data = Buffer.from(JSON.stringify(input, null, 2) + '\n')
        assert.throws(() => cp0(data, vectors, mixed), /Different add42 request/)
    }
})

test('Reject a repeated move chain or outcome in an otherwise complete batch', () => {
    const { check } = cp0(raw, vectors, mixed)
    const inputs = [...parse(vectors).map(vector => vector.request), ...programs(mixed)]
    const terms = inputs.map((input, i) => [
        '"TvmConsumer.P02.Claim" "TvmConsumer.Literal' + i + '.input" "TvmConsumer.Literal' + i + '.code"',
        '(\\nat ' + (input.codeBocHex.length / 2 - 13) + ') (\\nat ' + decode(input.codeBocHex).length + ')',
        '"TvmConsumer.Listing' + i + '.expected" "TvmConsumer.Listing' + i + '.listing"',
        '× "TvmConsumer.Trial' + i + '.Trace" ×', claimType(input, String(i)),
        '×', conclusionType(input, String(i))
    ].join(' '))
    const name = 'TvmConsumer.Batch.checked'
    const text = JSON.stringify(name) + ' : ' + terms.join(' × ')
    // Passing the batch check alone still leaves the quantified rules unproved.
    assert.throws(() => check([{ name, text }]), /Wrong theorem type for TvmConsumer.P03.range/)
    const other = text.replace('Execution279.moves', 'Execution278.moves')
    assert.throws(() => check([{ name, text: other }]), /Wrong batch claim for /)
    const repeated = text.replace('Outcome279.expected', 'Outcome278.expected')
    assert.throws(() => check([{ name, text: repeated }]), /Wrong batch claim for /)
    assert.throws(() => check([{ name, text }, { name, text }]), /Invalid TVM statement/)
})

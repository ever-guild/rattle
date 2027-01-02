import assert from 'node:assert/strict'
import { Cell as TonCell } from '@ton/core'
import { test } from 'node:test'
import { cellInfo, decodeBoc, encodeBoc, type Cell } from '../lib/cells/boc.ts'

const emptyGolden = 'b5ee9c72010101010002000000'
const oneGolden = 'b5ee9c72010101010003000001c0'
const right = (fn: () => unknown, code: string) =>
    assert.throws(
        fn,
        (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === code
    )
const make = (bits = '', refs: number[] = []): Cell => ({ bits, refs })

test('cp0 ordinary BoC fixed bytes, empty root and one-bit top-up', () => {
    assert.equal(encodeBoc([make()]), emptyGolden)
    assert.equal(encodeBoc([make('1')]), oneGolden)
    assert.deepEqual(decodeBoc(emptyGolden), [make()])
    assert.deepEqual(decodeBoc(oneGolden), [make('1')])
    assert.equal(
        encodeBoc(decodeBoc('b5ee9c7201010101000700000a80148016a0')),
        'b5ee9c7201010101000700000a80148016a0'
    )
})

test('round trips bit boundaries and zero through four ordered refs', () => {
    for (const n of [0, 1, 7, 8, 9, 1023]) {
        const bits = Array.from({ length: n }, (_, i) => String(i % 3 === 0 ? 1 : 0)).join('')
        const cells = [make(bits, [1, 2, 1, 3]), make('0101'), make('0'), make('111')]
        const encoded = encodeBoc(cells)
        assert.deepEqual(decodeBoc(encoded), cells)
        const exact = TonCell.fromBoc(Buffer.from(encoded, 'hex'))[0]!
        const info = cellInfo(cells)[0]!
        assert.equal(exact.hash(0).toString('hex'), info.hash)
        assert.equal(exact.depth(0), info.depth)
    }
    for (let n = 0; n <= 4; n++) {
        const cells = [
            make(
                '',
                Array.from({ length: n }, (_, i) => i + 1)
            ),
            ...Array.from({ length: n }, () => make())
        ]
        assert.deepEqual(decodeBoc(encodeBoc(cells)), cells)
    }
})

test('preserves physical duplicate cells, repeated refs and child order', () => {
    const cells = [make('', [2, 1, 2]), make('1'), make('1')]
    const encoded = encodeBoc(cells)
    assert.deepEqual(decodeBoc(encoded), cells)
    const built = TonCell.fromBoc(Buffer.from(encoded, 'hex'))[0]!
    assert.equal(built.refs.length, 3)
    assert.equal(cellInfo(cells)[1]!.hash, cellInfo(cells)[2]!.hash)
})

test('validates malformed envelopes, top-up, table reachability and special cells', () => {
    for (const hex of [
        '',
        '00',
        'b5ee9c72',
        emptyGolden.slice(0, -2),
        emptyGolden + '00',
        emptyGolden.toUpperCase()
    ])
        right(() => decodeBoc(hex), 'INVALID_REQUEST')
    right(() => decodeBoc(emptyGolden.replace('0101', '0201')), 'UNSUPPORTED_PROFILE')
    right(() => decodeBoc(emptyGolden.replace('0000', '0001')), 'INVALID_REQUEST')
    const badTopup = oneGolden.replace('c0', '80')
    right(() => decodeBoc(badTopup), 'INVALID_REQUEST')
    right(() => encodeBoc([make('0', [0])]), 'INVALID_REQUEST')
    right(() => cellInfo([make('', [0])]), 'INVALID_REQUEST')
    right(() => encodeBoc([make(), make()]), 'INVALID_REQUEST')
    const exotic = 'b5ee9c72010101010002000800'
    right(() => decodeBoc(exotic), 'UNSUPPORTED_PROFILE')
})

test('cellInfo accepts backward references and disconnected runtime cells', () => {
    const cells = [make('1'), make('0', [0]), make('101', [1])]
    const info = cellInfo(cells)
    assert.deepEqual(
        info.map((x) => x.depth),
        [0, 1, 2]
    )
    const core = TonCell.fromBoc(Buffer.from(encodeBoc([make('1')]), 'hex'))[0]!
    assert.equal(info[0]!.hash, core.hash(0).toString('hex'))
})

test('two-byte payload length and redundant whole-byte top-up', () => {
    const cells = [make('1'.repeat(1023), [1]), make('0'.repeat(1023))]
    const raw = encodeBoc(cells)
    assert.equal(raw.slice(0, 12), 'b5ee9c720102')
    assert.deepEqual(decodeBoc(raw), cells)
    right(() => decodeBoc('b5ee9c7201010101000300000180'), 'INVALID_REQUEST')
    right(() => decodeBoc('b5ee9c72010101010004000003ff80'), 'INVALID_REQUEST')
})

test('preserves every legal bit length even when the data ends in a long zero run', () => {
    for (let n = 0; n <= 1023; n++) {
        const bits = n ? '1' + '0'.repeat(n - 1) : ''
        const root = make(bits)
        assert.deepEqual(decodeBoc(encodeBoc([root])), [root], String(n))
    }
    const chain = (size: number) => Array.from({ length: size }, (_, i) => make('', i ? [i - 1] : []))
    assert.equal(cellInfo(chain(513)).at(-1)?.depth, 512)
    right(() => cellInfo(chain(514)), 'UNSUPPORTED_PROFILE')
})

import assert from 'node:assert/strict'
import { BitString, Builder, Cell as TonCell, beginCell } from '@ton/core'
import { test } from 'node:test'
import { decodeBoc, type Cell } from '../lib/getter/boc.ts'
import { Failure } from '../lib/data.ts'

const bits = (value: string) => {
    const bytes = Buffer.alloc(Math.ceil(value.length / 8))
    for (let bit = 0; bit < value.length; bit++)
        if (value[bit] === '1') bytes[Math.floor(bit / 8)]! |= 1 << (7 - (bit % 8))
    return new BitString(bytes, 0, value.length)
}
const hex = (source: Builder | TonCell) =>
    ('endCell' in source ? source.endCell() : source).toBoc({ idx: false, crc32: false }).toString('hex')
const error = (code: string) => (e: unknown) => e instanceof Failure && e.code === code

test('decodes an ordinary single root with byte-aligned and top-upped bits', () => {
    for (const value of ['', '1', '1010101', '10101010', '1'.repeat(1023)]) {
        const boc = hex(beginCell().storeBits(bits(value)))
        const decoded = decodeBoc(boc)
        assert.deepEqual(decoded.cells, [{ bits: value, refs: [] } satisfies Cell])
        assert.equal(decoded.width, 1)
        assert.equal(decoded.offsetWidth, boc.length / 2 < 256 ? 1 : 2)
        assert.equal(decoded.byteLength, boc.length / 2)
    }
})

test('keeps physical order and supports the shortest two-byte index width for a balanced DAG', () => {
    let level = Array.from({ length: 256 }, (_, i) => beginCell().storeUint(i, 8).endCell())
    while (level.length > 4) {
        const next = []
        for (let i = 0; i < level.length; i += 4) {
            const builder = beginCell()
            for (const ref of level.slice(i, i + 4)) builder.storeRef(ref)
            next.push(builder.endCell())
        }
        level = next
    }
    const root = beginCell()
    for (const ref of level) root.storeRef(ref)
    const boc = hex(root)
    const decoded = decodeBoc(boc)
    assert.equal(decoded.width, 2)
    assert.equal(decoded.cells.length, 341)
    assert.equal(decoded.cells[0]!.refs.length, level.length)
    assert.equal(decoded.rootHash, root.endCell().hash().toString('hex'))
    assert.ok(decoded.depth <= 64)
})

test('rejects malformed, noncanonical and out-of-profile headers', () => {
    const simple = hex(beginCell().storeUint(1, 1))
    for (const malformed of [
        simple.toUpperCase(),
        simple.slice(0, -2),
        simple + '00',
        simple.replace('b5ee9c72', 'b5ee9c73')
    ])
        assert.throws(() => decodeBoc(malformed), error('INVALID_REQUEST'))

    // Header flag bits for index and CRC are unsupported by this profile.
    for (const flags of ['81', '41'])
        assert.throws(
            () => decodeBoc(simple.replace('b5ee9c7201', 'b5ee9c72' + flags)),
            error('UNSUPPORTED_PROFILE')
        )
    assert.throws(() => decodeBoc(simple.replace('0001c0', '0801c0')), error('UNSUPPORTED_PROFILE'))
})

test('rejects invalid topology, unreachable cells, malformed top-up and excessive depth', () => {
    const rootOnly = hex(beginCell().storeUint(1, 1))
    // Set the top-up marker byte to zero while retaining its odd descriptor.
    const noMarker = rootOnly.slice(0, -2) + '00'
    assert.throws(() => decodeBoc(noMarker), error('INVALID_REQUEST'))

    // A one-cell root cannot point to itself: reference zero is not forward.
    const selfRef = 'b5ee9c7201010101000400010100'
    assert.throws(() => decodeBoc(selfRef), error('INVALID_REQUEST'))

    // Both cells parse, but cell one is unreachable from the declared root zero.
    const unreachable = 'b5ee9c72010102010004000000000000'
    assert.throws(() => decodeBoc(unreachable), error('INVALID_REQUEST'))

    const dangling = beginCell().storeRef(beginCell().endCell()).endCell()
    const encoded = hex(dangling)
    // Existing @ton/core serialization is reachable; alter its root ref to point past end.
    assert.throws(() => decodeBoc(encoded.replace(/([0-9a-f]{2})$/, 'ff')), error('INVALID_REQUEST'))

    let deep = beginCell().endCell()
    for (let i = 0; i < 65; i++) deep = beginCell().storeRef(deep).endCell()
    assert.throws(() => decodeBoc(hex(beginCell().storeRef(deep).endCell())), error('UNSUPPORTED_PROFILE'))
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dictionary, type DictOp } from '../lib/cells/dictionary.ts'
import type { Cell } from '../lib/cells/boc.ts'
import { Failure } from '../lib/data.ts'

type Fake = {
    port: {
        cell: (id: number) => Cell
        load: (id: number) => void
        create: (cell: Cell) => number
    }
    cells: Map<number, Cell>
    loads: number[]
    created: Cell[]
}

function fake(initial: Record<number, Cell> = {}, alias = false): Fake {
    const cells = new Map<number, Cell>(
        Object.entries(initial).map(([k, v]): [number, Cell] => [Number(k), v])
    )
    const loads: number[] = []
    const created: Cell[] = []
    let next = 100
    return {
        cells,
        loads,
        created,
        port: {
            cell: (id) => cells.get(id)!,
            load: (id) => loads.push(id),
            create: (cell) => {
                created.push(cell)
                const id = alias ? 7 : next++
                cells.set(id, cell)
                return id
            }
        }
    }
}

const unsupported = (fn: () => unknown) =>
    assert.throws(
        fn,
        (error: unknown) =>
            error instanceof Failure && error.status === 2 && error.code === 'UNSUPPORTED_PROFILE'
    )

function apply(f: Fake, op: DictOp, width: number, root: number | null, key = 0n, value = 2) {
    return dictionary(op, width, root, key, value, f.port)
}

test('one-bit canonical singleton labels, root-empty operations and ref lookup', () => {
    const f = fake()
    const stored = apply(f, 'DICTUSETREF', 1, null, 1n, 9)
    assert.deepEqual(stored, { root: 100 })
    assert.deepEqual(f.created, [{ bits: '0101', refs: [9] }])
    assert.deepEqual(apply(f, 'DICTUGETREF', 1, 100, 1n), {
        found: true,
        key: 1n,
        value: 9
    })
    assert.deepEqual(f.loads, [100])

    const empty = fake()
    assert.deepEqual(apply(empty, 'DICTUGETREF', 1, null, 0n), { found: false })
    assert.deepEqual(apply(empty, 'DICTUMINREF', 1, null), { found: false })
    assert.deepEqual(apply(empty, 'DICTUMAXREF', 1, null), { found: false })
    assert.deepEqual(empty.loads, [])
})

test('one-bit split creates old child, new child, then fork; extrema and update preserve order', () => {
    const f = fake({ 10: { bits: '0100', refs: [5] } })
    const split = apply(f, 'DICTUSETREF', 1, 10, 1n, 8)
    assert.deepEqual(split, { root: 102 })
    assert.deepEqual(f.loads, [10])
    assert.deepEqual(f.created, [
        { bits: '00', refs: [5] },
        { bits: '00', refs: [8] },
        { bits: '00', refs: [100, 101] }
    ])
    assert.deepEqual(apply(f, 'DICTUMINREF', 1, 102), {
        found: true,
        key: 0n,
        value: 5
    })
    assert.deepEqual(apply(f, 'DICTUMAXREF', 1, 102), {
        found: true,
        key: 1n,
        value: 8
    })
    assert.deepEqual(f.loads.slice(1), [102, 100, 102, 101])

    const update = fake({
        20: { bits: '00', refs: [3] },
        21: { bits: '00', refs: [4] },
        22: { bits: '00', refs: [20, 21] }
    })
    assert.deepEqual(apply(update, 'DICTUSETREF', 1, 22, 1n, 44), { root: 101 })
    assert.deepEqual(update.loads, [22, 21])
    assert.deepEqual(update.created, [
        { bits: '00', refs: [44] },
        { bits: '00', refs: [20, 100] }
    ])
})

test('get misses still load traversed cells; bad unsigned keys do not load', () => {
    const f = fake({ 10: { bits: '0100', refs: [4] } })
    assert.deepEqual(apply(f, 'DICTUGETREF', 1, 10, 1n), { found: false })
    assert.deepEqual(f.loads, [10])
    assert.deepEqual(apply(f, 'DICTUGETREF', 1, 10, -1n), { found: false })
    assert.deepEqual(f.loads, [10])
    assert.deepEqual(apply(f, 'DICTUSETREF', 1, 10, 2n, 7), { fault: 5 })
    assert.deepEqual(f.loads, [10])
})

test('canonical 256-bit singleton encodings cover uniform and standard long labels', () => {
    const f = fake()
    const zero = apply(f, 'DICTUSETREF', 256, null, 0n, 1)
    const one = apply(f, 'DICTUSETREF', 256, null, (1n << 256n) - 1n, 2)
    const mixed = apply(f, 'DICTUSETREF', 256, null, 1n, 3)
    assert.deepEqual(zero, { root: 100 })
    assert.deepEqual(one, { root: 101 })
    assert.deepEqual(mixed, { root: 102 })
    assert.equal(f.created[0]!.bits, '110100000000')
    assert.equal(f.created[1]!.bits, '111100000000')
    assert.equal(f.created[2]!.bits, `10${'100000000'}${'0'.repeat(255)}1`)
    assert.equal(f.created[2]!.bits.length, 267)
    assert.deepEqual(apply(f, 'DICTUGETREF', 256, 102, 1n), {
        found: true,
        key: 1n,
        value: 3
    })
})

test('256-bit dictionary rejects a long label whose encoded key is 2^256', () => {
    const invalid = fake({ 13: { bits: `10100000001${'0'.repeat(256)}`, refs: [3] } })
    unsupported(() => apply(invalid, 'DICTUMINREF', 256, 13))
    assert.deepEqual(invalid.loads, [13])
})

test('256-bit split and unmodeled widths refuse; legal bad ref leaves return dict error', () => {
    const f = fake({
        10: { bits: `10${'100000000'}${'0'.repeat(255)}1`, refs: [3] }
    })
    unsupported(() => apply(f, 'DICTUSETREF', 256, 10, 0n, 4))
    assert.deepEqual(f.loads, [10])
    unsupported(() => apply(fake(), 'DICTUSETREF', 8, null))
    unsupported(() => apply(fake(), 'DICTUMAXREF', 0, null))

    const badLeaf = fake({ 11: { bits: '0100', refs: [] } })
    assert.deepEqual(apply(badLeaf, 'DICTUGETREF', 1, 11, 0n), { fault: 10 })
    assert.deepEqual(badLeaf.loads, [11])
    unsupported(() => apply(fake({ 12: { bits: '1111', refs: [4] } }), 'DICTUGETREF', 1, 12, 1n))
    assert.deepEqual(apply(fake(), 'DICTUGETREF', 1024, null), { fault: 5 })
    assert.deepEqual(apply(fake(), 'DICTUMAXREF', 257, null), { fault: 5 })
})

test('every create call is charged even when the port aliases returned IDs', () => {
    const f = fake({ 10: { bits: '0100', refs: [6] } }, true)
    assert.deepEqual(apply(f, 'DICTUSETREF', 1, 10, 1n, 6), { root: 7 })
    assert.equal(f.created.length, 3)
})

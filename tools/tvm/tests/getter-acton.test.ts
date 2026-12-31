import assert from 'node:assert/strict'
import { Address, beginCell, Cell, Dictionary } from '@ton/core'
import { test } from 'node:test'
import { readActon, validateBooks } from '../lib/getter/acton.ts'

const addresses = {
    master: Address.parseRaw('0:a1c2bb12cade43ae884c99a10e6d1bbccea08b0b84e48fc14b3388c4c5d93f95'),
    supplier: Address.parseRaw('0:9b69cea0a69366ef4ce61526c3b497787b797415c1214a9d4484e56a96f73b97'),
    borrower: Address.parseRaw('0:d200e1c8f554630fe7591125988513bcdc533b3d29163d205404ba007618f003')
}
const cell = (tag: number) => beginCell().storeUint(tag, 8).endCell()
const code = beginCell().storeUint(0x5a, 8).endCell()
const original = code.toBoc({ idx: false, crc32: false })
function account(address: Address, data: Cell) {
    return beginCell()
        .storeAddress(address)
        .storeCoins(9999999979399n)
        .storeRef(code)
        .storeRef(data)
        .endCell()
}
function record() {
    const b = beginCell()
    for (const [id, value] of [
        [79099, 254],
        [79099, -1],
        [79099, 0],
        [85756, 317],
        [85756, -2],
        [71695, 254]
    ] as const) {
        b.storeUint(id, 17).storeInt(0, 32).storeUint(100, 32).storeInt(value, 64)
        if (id === 71695) b.storeInt(1, 64)
    }
    return b.endCell()
}
function capture(extra = false) {
    const root = beginCell()
        .storeRef(account(addresses.master, cell(1)))
        .storeRef(account(addresses.supplier, cell(2)))
        .storeRef(account(addresses.borrower, cell(3)))
        .storeRef(record())
    if (extra) root.storeBit(1)
    return root.endCell().toBoc({ idx: false, crc32: false })
}

// Storage fixture serialization mirrors books.tolk without reading its artifact files.
function storageBooks() {
    const config = beginCell()
        .storeDict(null)
        .storeInt(-1, 8)
        .storeAddress(addresses.supplier)
        .storeRef(beginCell().endCell())
        .storeDict(null)
        .storeAddress(addresses.supplier)
        .endCell()
    const assets = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.Buffer(68))
    const rates = Buffer.alloc(68)
    rates.writeBigUInt64BE(1000000000000n, 0)
    rates.writeBigUInt64BE(1000000000000n, 8)
    rates.writeBigInt64BE(254n, 16)
    rates.writeBigInt64BE(1n, 24)
    rates.writeUInt32BE(1750000000, 32)
    assets.set(42n, rates)
    const master = beginCell()
        .storeRef(beginCell().endCell())
        .storeRef(beginCell().endCell())
        .storeRef(config)
        .storeDict(assets)
        .endCell()
    const position = (owner: Address, principal: number) => {
        const positions = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.BigInt(64))
        positions.set(42n, BigInt(principal))
        return beginCell()
            .storeCoins(8)
            .storeAddress(addresses.master)
            .storeAddress(owner)
            .storeDict(positions)
            .storeInt(0, 64)
            .storeUint(0, 3)
            .endCell()
    }
    return {
        master,
        supplier: position(addresses.supplier, 254),
        borrower: position(addresses.borrower, -1)
    }
}

test('reads a synthetic four-ref Acton capture and validates independent books layout', () => {
    const data = storageBooks()
    const root = beginCell()
        .storeRef(account(addresses.master, data.master))
        .storeRef(account(addresses.supplier, data.supplier))
        .storeRef(account(addresses.borrower, data.borrower))
        .storeRef(record())
        .endCell()
    const result = readActon(root.toBoc({ idx: false, crc32: false }), original, original)
    assert.deepEqual(result.accounts.master, {
        address: addresses.master.toRawString(),
        balance: '9999999979399',
        dataBocHex: data.master.toBoc({ idx: false, crc32: false }).toString('hex')
    })
    assert.equal(result.calls.length, 6)
    assert.deepEqual(result.calls.at(-1)?.stack, ['254', '1'])
    validateBooks(result.accounts)
})

test('rejects bad shape, code mount, records and non-fixture data as incomplete evidence', () => {
    assert.throws(() => readActon(Buffer.alloc(0), original, original), { code: 'INCOMPLETE_EVIDENCE' })
    assert.throws(() => readActon(capture(true), original, original), { code: 'INCOMPLETE_EVIDENCE' })
    assert.throws(() => readActon(capture(), cell(0).toBoc({ idx: false, crc32: false }), original), {
        code: 'INCOMPLETE_EVIDENCE'
    })
    const wrong = beginCell()
        .storeRef(account(addresses.master, cell(0)))
        .storeRef(account(addresses.supplier, cell(0)))
        .storeRef(account(addresses.borrower, cell(0)))
        .storeRef(beginCell().endCell())
        .endCell()
    assert.throws(() => readActon(wrong.toBoc(), original, original), { code: 'INCOMPLETE_EVIDENCE' })
    const parsed = readActon(capture(), original, original)
    assert.throws(
        () =>
            validateBooks({
                ...parsed.accounts,
                supplier: { ...parsed.accounts.supplier, dataBocHex: cell(8).toBoc().toString('hex') }
            }),
        { code: 'INCOMPLETE_EVIDENCE' }
    )
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { beginCell } from '@ton/core'
import { forwardFee } from '../src/snapshot-forward.ts'

test('Forwarding charges the root once and each shared child once', () => {
    const tariff = { lumpPrice: 1000n, bitPrice: 32768n, cellPrice: 65536n, firstFrac: 32768n }
    const child = beginCell().storeUint(0, 15).endCell()
    const root = beginCell().storeUint(0, 10).storeRef(child).storeRef(child).endCell()
    assert.deepEqual(forwardFee(child, tariff), {
        bits: 0n,
        cells: 0n,
        total: 1000n,
        collected: 500n,
        remaining: 500n
    })
    assert.deepEqual(forwardFee(root, tariff), {
        bits: 15n,
        cells: 1n,
        total: 1009n,
        collected: 504n,
        remaining: 505n
    })
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { Address, beginCell, storeShardAccount } from '@ton/core'
import { gasFee, storageFee } from '../src/snapshot-tariffs.ts'

const shard = (lastPaid: number, cells: bigint, bits: bigint) =>
    beginCell()
        .store(
            storeShardAccount({
                lastTransactionHash: 0n,
                lastTransactionLt: 7n,
                account: {
                    addr: new Address(0, Buffer.alloc(32, 1)),
                    storageStats: { used: { cells, bits }, storageExtra: null, lastPaid },
                    storage: {
                        lastTransLt: 7n,
                        balance: { coins: 1000000000n },
                        state: { type: 'uninit' }
                    }
                }
            })
        )
        .endCell()

test('gas tariffs apply flat gas and ceil fixed-point cost', () => {
    const first = { flatGasLimit: 100n, flatGasPrice: 10n, gasPrice: 65536n }
    const second = { flatGasLimit: 100n, flatGasPrice: 10n, gasPrice: 32768n }
    assert.equal(gasFee(100n, first), 10n)
    assert.equal(gasFee(102n, first), 12n)
    assert.equal(gasFee(102n, second), 11n)
})

test('storage tariffs charge actual ShardAccount counters across tariff boundary', () => {
    const account = shard(100, 2n, 10n)
    const prices = [
        {
            validSince: 100,
            bitPrice: 65536n,
            cellPrice: 131072n,
            masterchainBitPrice: 131072n,
            masterchainCellPrice: 262144n
        },
        {
            validSince: 110,
            bitPrice: 131072n,
            cellPrice: 262144n,
            masterchainBitPrice: 262144n,
            masterchainCellPrice: 524288n
        }
    ]
    // First 10 seconds: (10*1 + 2*2); next 10: doubled; sum is 420 nanotons.
    assert.equal(storageFee(account, 120, prices), 420n)
    assert.equal(storageFee(account, 120, prices, true), 840n)
    assert.equal(storageFee(shard(0, 2n, 10n), 120, prices), 0n)
})

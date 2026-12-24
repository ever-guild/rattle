import type { ForwardPrices } from './snapshot-forward.ts'
import { Dictionary, loadShardAccount, type Slice } from '@ton/core'
import type { Cell } from '@ton/core'

// ConfigParam 20 and 21 use the same price format
export type GasTariff = { flatGasLimit: bigint; flatGasPrice: bigint; gasPrice: bigint }
// ConfigParam 18 stores prices with 16 fractional bits
export type StorageTariff = {
    validSince: number
    bitPrice: bigint
    cellPrice: bigint
    masterchainBitPrice: bigint
    masterchainCellPrice: bigint
}

const U64 = (1n << 64n) - 1n
function natural(value: bigint, field: string) {
    if (value < 0n || value > U64) throw new RangeError(`${field} must fit uint64`)
}

export function gasFee(gasUsed: bigint, tariff: GasTariff): bigint {
    if (gasUsed < 0n || gasUsed > U64) throw new RangeError('gasUsed must fit uint64')
    natural(tariff.flatGasLimit, 'flatGasLimit')
    natural(tariff.flatGasPrice, 'flatGasPrice')
    natural(tariff.gasPrice, 'gasPrice')
    return gasUsed <= tariff.flatGasLimit
        ? tariff.flatGasPrice
        : tariff.flatGasPrice + (tariff.gasPrice * (gasUsed - tariff.flatGasLimit) + 65535n) / 65536n
}

export function storageFee(
    shardAccountBefore: Cell,
    now: number,
    tariffs: readonly StorageTariff[],
    isMasterchain = false,
    isSpecial = false
): bigint {
    if (!Number.isSafeInteger(now) || now < 0 || now > 0xffffffff) throw new RangeError('now must fit uint32')
    if (
        tariffs.some(
            (t) => !Number.isSafeInteger(t.validSince) || t.validSince < 0 || t.validSince > 0xffffffff
        )
    )
        throw new RangeError('validSince must fit uint32')
    for (const t of tariffs) {
        natural(t.bitPrice, 'bitPrice')
        natural(t.cellPrice, 'cellPrice')
        natural(t.masterchainBitPrice, 'masterchainBitPrice')
        natural(t.masterchainCellPrice, 'masterchainCellPrice')
    }
    const account = loadShardAccount(shardAccountBefore.beginParse()).account
    if (
        !account ||
        now <= account.storageStats.lastPaid ||
        account.storageStats.lastPaid === 0 ||
        isSpecial ||
        !tariffs.length
    )
        return 0n
    const prices = [...tariffs].sort((a, b) => a.validSince - b.validSince)
    if (new Set(prices.map((p) => p.validSince)).size !== prices.length)
        throw new RangeError('duplicate validSince')
    if (now <= prices[0].validSince) return 0n
    let i = prices.length
    while (i && prices[i - 1].validSince > account.storageStats.lastPaid) i--
    if (i) i--
    let upto = Math.max(account.storageStats.lastPaid, prices[0].validSince)
    let total = 0n
    for (; i < prices.length && upto < now; i++) {
        const until = i < prices.length - 1 ? Math.min(now, prices[i + 1].validSince) : now
        if (upto < until) {
            if (upto < prices[i].validSince) throw new RangeError('invalid tariff interval')
            const p = prices[i]
            const bits = isMasterchain ? p.masterchainBitPrice : p.bitPrice
            const cells = isMasterchain ? p.masterchainCellPrice : p.cellPrice
            total +=
                (account.storageStats.used.bits * bits + account.storageStats.used.cells * cells) *
                BigInt(until - upto)
        }
        upto = until
    }
    return (total + 65535n) >> 16n
}
function tag(slice: Slice, value: number) {
    if (slice.loadUint(8) !== value) throw new RangeError('Unknown configuration format')
}

export function basechainTariffs(config: Cell) {
    const params = Dictionary.loadDirect(Dictionary.Keys.Int(32), Dictionary.Values.Cell(), config)
    function param(index: number) {
        const cell = params.get(index)
        if (!cell) throw new RangeError('Missing ConfigParam ' + index)
        return cell
    }
    const history = Dictionary.loadDirect(
        Dictionary.Keys.Uint(32),
        {
            parse(s: Slice): StorageTariff {
                tag(s, 0xcc)
                const item = {
                    validSince: s.loadUint(32),
                    bitPrice: s.loadUintBig(64),
                    cellPrice: s.loadUintBig(64),
                    masterchainBitPrice: s.loadUintBig(64),
                    masterchainCellPrice: s.loadUintBig(64)
                }
                s.endParse()
                return item
            },
            serialize() {
                throw new Error('Read only')
            }
        },
        param(18)
    )
    if (!history.size || history.keys().some((key) => key !== history.get(key)?.validSince))
        throw new RangeError('Invalid storage price history')
    const g = param(21).beginParse()
    let flatGasLimit = 0n,
        flatGasPrice = 0n
    if (g.preloadUint(8) === 0xd1) {
        g.skip(8)
        flatGasLimit = g.loadUintBig(64)
        flatGasPrice = g.loadUintBig(64)
    }
    const kind = g.loadUint(8)
    if (kind !== 0xde && kind !== 0xdd) throw new RangeError('Unknown gas tariff')
    const gas: GasTariff = { flatGasLimit, flatGasPrice, gasPrice: g.loadUintBig(64) }
    g.skip(64 * (kind === 0xde ? 6 : 5)).endParse()
    const f = param(25).beginParse()
    tag(f, 0xea)
    const forward: ForwardPrices = {
        lumpPrice: f.loadUintBig(64),
        bitPrice: f.loadUintBig(64),
        cellPrice: f.loadUintBig(64),
        firstFrac: f.skip(32).loadUintBig(16)
    }
    f.skip(16).endParse()
    return { storage: history.values(), gas, forward }
}

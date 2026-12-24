import { Dictionary, type Cell } from '@ton/core'

export type ForwardPrices = {
    lumpPrice: bigint
    bitPrice: bigint
    cellPrice: bigint
    firstFrac: bigint
}

// The root layout matters for fees and message identity, keep the cell as sent
export function outgoingCells(transaction: Cell) {
    const messages = transaction.refs[0].beginParse()
    messages.loadMaybeRef()
    const out = messages.loadDict(Dictionary.Keys.Uint(15), Dictionary.Values.Cell())
    messages.endParse()
    return out
}

export function forwardFee(root: Cell, tariff: ForwardPrices) {
    const seen = new Set<string>()
    const pending = [...root.refs]
    let bits = 0n
    while (pending.length) {
        const cell = pending.pop()!
        const key = cell.hash().toString('hex')
        if (seen.has(key)) continue
        seen.add(key)
        bits += BigInt(cell.bits.length)
        pending.push(...cell.refs)
    }
    const cells = BigInt(seen.size)
    const total = tariff.lumpPrice + ((bits * tariff.bitPrice + cells * tariff.cellPrice + 65535n) >> 16n)
    const collected = (total * tariff.firstFrac) >> 16n
    return { cells, bits, total, collected, remaining: total - collected }
}

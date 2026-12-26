import { beginCell, Dictionary, loadCommonMessageInfo, type Cell } from '@ton/core'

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

// Internal message headers end in created_lt:uint64 and created_at:uint32
// Copy the original bits and references to preserve the sender's choice of body layout
export function relativeMessageHash(root: Cell, transactionLt: bigint) {
    const header = root.beginParse()
    const info = loadCommonMessageInfo(header)
    if (info.type !== 'internal') throw new RangeError('Expected an internal send')
    const original = root.beginParse()
    const prefix = original.loadBits(header.offsetBits - 64 - 32)
    return beginCell()
        .storeBits(prefix)
        .storeUint(info.createdLt - transactionLt, 64)
        .storeSlice(original.skip(64))
        .endCell()
        .hash()
        .toString('hex')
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

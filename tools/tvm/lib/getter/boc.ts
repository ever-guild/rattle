import { BitString, Cell as TonCell, beginCell } from '@ton/core'
import { getBitsDescriptor, getRefsDescriptor } from '@ton/core/dist/boc/cell/descriptor.js'
import { Failure } from '../data.ts'
import { dataBase, depthLimit } from './types.ts'

export type Cell = { bits: string; refs: number[] }
type ParsedCell = Cell & { descriptor1: number; descriptor2: number }

const invalid = (reason: string): never => {
    throw new Failure(2, 'INVALID_REQUEST', reason)
}
const unsupported = (reason: string): never => {
    throw new Failure(2, 'UNSUPPORTED_PROFILE', reason)
}

class Reader {
    at = 0
    readonly bytes: Buffer
    constructor(bytes: Buffer) {
        this.bytes = bytes
    }
    take(size: number): Buffer {
        if (!Number.isSafeInteger(size) || size < 0 || this.at + size > this.bytes.length)
            invalid('Truncated BoC')
        const out = this.bytes.subarray(this.at, this.at + size)
        this.at += size
        return out
    }
    uint(size: number): number {
        let value = 0
        for (const byte of this.take(size)) value = value * 256 + byte
        return value
    }
}

function parseCell(reader: Reader): ParsedCell {
    const descriptor1 = reader.uint(1)
    const descriptor2 = reader.uint(1)
    const refs = descriptor1 & 7
    if (refs > 4) invalid('A cell has more than four references')
    if (descriptor1 & 0x08) unsupported('Exotic cells are outside the getter profile')
    if (descriptor1 & 0xf0)
        unsupported('Nonzero cell level or stored hash bits are outside the getter profile')
    const byteCount = Math.ceil(descriptor2 / 2)
    if (byteCount > 128) invalid('Cell bit length exceeds 1023')
    const data = reader.take(byteCount)
    const topUpped = descriptor2 % 2 === 1
    let bitLength = byteCount * 8
    if (topUpped) {
        if (!byteCount || (data[byteCount - 1] & 127) === 0) invalid('Missing top-up marker')
        const last = data[byteCount - 1]
        let marker = 0
        while (((last >> marker) & 1) === 0) marker++
        bitLength = 8 * (byteCount - 1) + 7 - marker
    }
    const bits = Array.from(data, (byte) => byte.toString(2).padStart(8, '0'))
        .join('')
        .slice(0, bitLength)
    return { bits, refs: Array.from({ length: refs }, () => 0), descriptor1, descriptor2 }
}

function packBits(value: string): Buffer {
    const bytes = Buffer.alloc(Math.ceil(value.length / 8))
    for (let bit = 0; bit < value.length; bit++)
        if (value[bit] === '1') bytes[Math.floor(bit / 8)]! |= 1 << (7 - (bit % 8))
    return bytes
}

export function decodeBoc(hex: string): {
    width: number
    offsetWidth: number
    byteLength: number
    cells: Cell[]
    rootHash: string
    depth: number
} {
    try {
        if (typeof hex !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(hex))
            invalid('Expected lower-case, even-length BoC hex')
        const bytes = Buffer.from(hex, 'hex')
        const reader = new Reader(bytes)
        if (reader.uint(4) !== 0xb5ee9c72) invalid('Invalid BoC magic')
        const flags = reader.uint(1)
        const width = flags & 7
        const hasIndex = (flags & 0x80) !== 0
        const hasCrc = (flags & 0x40) !== 0
        const hasCache = (flags & 0x20) !== 0
        const reserved = flags & 0x18
        if (hasIndex || hasCrc || hasCache || reserved)
            unsupported('Indexed, CRC, cache, or noncanonical BoC flags are outside the getter profile')
        if (width !== 1 && width !== 2) unsupported('Only one- and two-byte cell indices are supported')
        const offsetWidth = reader.uint(1)
        if (offsetWidth !== 1 && offsetWidth !== 2)
            unsupported('Only one- and two-byte payload sizes are supported')
        const cellCount = reader.uint(width)
        const rootCount = reader.uint(width)
        const absentCount = reader.uint(width)
        const payloadSize = reader.uint(offsetWidth)
        if (cellCount < 1 || cellCount > dataBase || rootCount !== 1 || absentCount !== 0)
            unsupported('Expected 1..512 cells, one root, and no absent cells')
        if (payloadSize > 65535) unsupported('BoC payload exceeds 65535 bytes')
        if (width !== (cellCount > 255 ? 2 : 1)) unsupported('Cell index width is not shortest')
        if (offsetWidth !== (payloadSize > 255 ? 2 : 1)) unsupported('Payload size width is not shortest')
        const rootIndex = reader.uint(width)
        if (rootIndex !== 0) unsupported('The sole root must be cell zero')
        if (reader.at + payloadSize !== bytes.length) invalid('BoC payload length does not match wire length')

        const payloadEnd = reader.at + payloadSize
        const parsed: ParsedCell[] = []
        for (let i = 0; i < cellCount; i++) {
            const cell = parseCell(reader)
            for (let r = 0; r < cell.refs.length; r++) {
                const ref = reader.uint(width)
                if (ref <= i || ref >= cellCount) invalid('References must point forward to a cell')
                cell.refs[r] = ref
            }
            parsed.push(cell)
        }
        if (reader.at !== payloadEnd) invalid('Cell payload has trailing or missing bytes')

        const seen = new Uint8Array(cellCount)
        const pending = [0]
        while (pending.length) {
            const i = pending.pop()!
            if (seen[i]) continue
            seen[i] = 1
            for (const ref of parsed[i]!.refs) pending.push(ref)
        }
        if (seen.some((value) => value === 0))
            invalid('Every serialized cell must be reachable from root zero')

        const depths = new Uint16Array(cellCount)
        for (let i = cellCount - 1; i >= 0; i--) {
            const depth = parsed[i]!.refs.reduce((max, ref) => Math.max(max, 1 + depths[ref]!), 0)
            if (depth > depthLimit) unsupported('Cell depth exceeds 64')
            depths[i] = depth
        }

        // @ton/core is the independent representation/hash cross-check.
        const tonCells = new Array<TonCell>(cellCount)
        for (let i = cellCount - 1; i >= 0; i--) {
            const wire = parsed[i]!
            const builder = beginCell()
            if (wire.bits.length) builder.storeBits(new BitString(packBits(wire.bits), 0, wire.bits.length))
            for (const ref of wire.refs) builder.storeRef(tonCells[ref]!)
            const cell = builder.endCell()
            if (cell.bits.length !== wire.bits.length || cell.refs.length !== wire.refs.length)
                invalid('Cell representation cross-check failed')
            if (
                getRefsDescriptor(cell.refs, 0, cell.type) !== wire.descriptor1 ||
                getBitsDescriptor(cell.bits) !== wire.descriptor2
            )
                invalid('Invalid cell descriptors')
            tonCells[i] = cell
        }
        const [external] = TonCell.fromBoc(bytes)
        if (!external?.equals(tonCells[0])) invalid('BoC decoder and @ton/core disagree on the root')
        const rootHash = tonCells[0]!.hash().toString('hex')
        const depth = tonCells[0]!.depth()
        if (depth !== depths[0]) invalid('Internal depth cross-check failed')
        return {
            width,
            offsetWidth,
            byteLength: bytes.length,
            cells: parsed.map(({ bits, refs }) => ({ bits, refs })),
            rootHash,
            depth
        }
    } catch (error) {
        if (error instanceof Failure) throw error
        return invalid(error instanceof Error ? error.message : 'Malformed BoC')
    }
}

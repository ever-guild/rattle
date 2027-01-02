import { beginCell, Cell as TonCell } from '@ton/core'
import { getBitsDescriptor, getRefsDescriptor } from '@ton/core/dist/boc/cell/descriptor.js'
import { Failure } from '../data.ts'

export type Cell = { bits: string; refs: number[] }
export type Table = Cell[]

const invalid = (reason: string): never => {
    throw new Failure(2, 'INVALID_REQUEST', reason)
}
const unsupported = (reason: string): never => {
    throw new Failure(2, 'UNSUPPORTED_PROFILE', reason)
}
const checkCell = (cell: Cell, count: number) => {
    if (!cell || typeof cell.bits !== 'string' || !/^[01]{0,1023}$/.test(cell.bits))
        invalid('cell bits must be 0..1023 binary characters')
    if (
        !Array.isArray(cell.refs) ||
        cell.refs.length > 4 ||
        cell.refs.some((r) => !Number.isInteger(r) || r < 0 || r >= count)
    )
        invalid('cell references must be valid ordered table indices, at most four')
}

function graph(
    cells: Cell[],
    roots: number[],
    maxDepth: number,
    requireReachable: boolean
): { order: number[]; depths: number[] } {
    const state = new Uint8Array(cells.length)
    const depths = new Array<number>(cells.length).fill(0)
    const order: number[] = []
    const visit = (n: number): number => {
        if (state[n] === 1) invalid('cell references contain a cycle')
        if (state[n] === 2) return depths[n]!
        state[n] = 1
        let depth = 0
        for (const ref of cells[n]!.refs) depth = Math.max(depth, visit(ref) + 1)
        if (depth > maxDepth) unsupported(`cell depth exceeds ${maxDepth}`)
        depths[n] = depth
        state[n] = 2
        order.push(n)
        return depth
    }
    for (const root of roots) visit(root)
    if (requireReachable && state.some((s) => s !== 2)) invalid('BoC contains unreachable cells')
    return { order, depths }
}

function standardCells(cells: Cell[], order: number[]): TonCell[] {
    const built = new Array<TonCell>(cells.length)
    for (const i of order) {
        const cell = cells[i]!
        const builder = beginCell()
        for (const bit of cell.bits) builder.storeBit(bit === '1')
        for (const ref of cell.refs) {
            const child = built[ref]
            if (!child) invalid('cell table is not acyclic')
            builder.storeRef(child)
        }
        built[i] = builder.endCell()
    }
    return built
}

export function cellInfo(cells: Cell[]): { hash: string; depth: number }[] {
    if (!Array.isArray(cells) || cells.length < 1 || cells.length > 2048)
        invalid('runtime cell table must contain 1..2048 cells')
    for (const cell of cells) checkCell(cell, cells.length)
    const { order, depths } = graph(
        cells,
        cells.map((_, i) => i),
        512,
        false
    )
    const built = standardCells(cells, order)
    return cells.map((cell, i) => {
        const value = built[i]!
        const depth = value.depth(0)
        const [d1, d2] = descriptor(cell)
        if (
            depth !== depths[i] ||
            getRefsDescriptor(value.refs, 0, value.type) !== d1 ||
            getBitsDescriptor(value.bits) !== d2
        )
            invalid('ordinary cell descriptor or depth mismatch')
        return { hash: value.hash(0).toString('hex'), depth }
    })
}

function topUp(bits: string): Buffer {
    if (bits.length === 0) return Buffer.alloc(0)
    const padded = bits.length % 8 === 0 ? bits : bits + '1' + '0'.repeat(7 - (bits.length % 8))
    const out = Buffer.alloc(padded.length / 8)
    for (let i = 0; i < padded.length; i += 8) out[i / 8] = Number.parseInt(padded.slice(i, i + 8), 2)
    return out
}
function descriptor(cell: Cell): Buffer {
    const data = topUp(cell.bits)
    return Buffer.concat([
        Buffer.from([cell.refs.length, Math.floor(cell.bits.length / 8) + Math.ceil(cell.bits.length / 8)]),
        data
    ])
}
function uint(value: number, width: number): Buffer {
    const out = Buffer.alloc(width)
    for (let i = width - 1; i >= 0; i--) {
        out[i] = value & 255
        value = Math.floor(value / 256)
    }
    if (value) invalid('BoC integer exceeds encoding width')
    return out
}

export function encodeBoc(cells: Cell[]): string {
    if (!Array.isArray(cells) || cells.length < 1 || cells.length > 64)
        invalid('BoC must contain 1..64 cells')
    for (let i = 0; i < cells.length; i++) {
        const cell = cells[i]!
        if (!cell || !Array.isArray(cell.refs)) invalid('invalid cell record')
        checkCell(cell, cells.length)
        if (cell.refs.some((r) => r <= i)) invalid('BoC references must be forward')
    }
    graph(cells, [0], 512, true)
    const bodies = cells.map(descriptor)
    const dataLength = bodies.reduce((sum, b, i) => sum + b.length + cells[i]!.refs.length, 0)
    const offBytes = dataLength <= 255 ? 1 : 2
    const pieces: Buffer[] = []
    for (let i = 0; i < cells.length; i++) {
        pieces.push(bodies[i]!)
        for (const ref of cells[i]!.refs) pieces.push(uint(ref, 1))
    }
    return Buffer.concat([
        Buffer.from('b5ee9c7201', 'hex'),
        uint(offBytes, 1),
        uint(cells.length, 1),
        Buffer.from([1, 0]),
        uint(dataLength, offBytes),
        uint(0, 1),
        ...pieces
    ]).toString('hex')
}

export function decodeBoc(hex: string): Cell[] {
    if (typeof hex !== 'string' || !/^(?:[0-9a-f]{2})+$/.test(hex))
        invalid('BoC must be lowercase even-length hex')
    const data = Buffer.from(hex, 'hex')
    if (data.length < 11 || data.subarray(0, 4).toString('hex') !== 'b5ee9c72')
        invalid('invalid BoC magic or truncated header')
    if (data[4] !== 1) {
        const flags = data[4]!
        if ((flags & 31) > 0 && (flags & 31) <= 4) unsupported('alternate BoC size width')
        if (flags & 0xe0) unsupported('indexed, CRC-protected or cache-bit BoC is outside cp0-cells-v1')
        invalid('invalid BoC flags')
    }
    const offBytes = data[5]!
    if (offBytes !== 1 && offBytes !== 2) unsupported('alternate BoC offset width')
    const count = data[6]!,
        roots = data[7]!,
        absent = data[8]!,
        total = offBytes === 1 ? data[9]! : data.readUInt16BE(9),
        rootPos = 9 + offBytes,
        root = data[rootPos]!
    if (data.length <= rootPos || count === 0 || roots === 0 || root >= count || roots > count)
        invalid('missing or invalid BoC root')
    if (count > 64) unsupported('more than 64 cells')
    if (roots !== 1) unsupported('cp0-cells-v1 supports one root')
    if (absent !== 0) unsupported('absent cells are unsupported')
    if (root !== 0) unsupported('cp0-cells-v1 root must be index zero')
    if (data.length !== rootPos + 1 + total) invalid('BoC total size does not match exact input length')
    if (total <= 255 && offBytes !== 1) unsupported('non-minimal BoC offset width')
    const end = data.length
    let pos = rootPos + 1
    const cells: Cell[] = []
    for (let i = 0; i < count; i++) {
        if (pos + 2 > end) invalid('truncated cell descriptor')
        const d1 = data[pos++]!,
            d2 = data[pos++]!
        if (d1 & 8) unsupported('exotic cells are explicitly unsupported')
        if (d1 & 0xf0) unsupported('stored cell hashes or nonzero level masks are unsupported')
        const refsN = d1 & 7
        if (refsN > 4) unsupported('cells with more than four references are unsupported')
        const bytesN = Math.ceil(d2 / 2)
        if (pos + bytesN + refsN > end) invalid('truncated cell bits or references')
        const raw = data.subarray(pos, pos + bytesN)
        pos += bytesN
        let bitLength: number
        if ((d2 & 1) === 0) bitLength = bytesN * 8
        else {
            if (bytesN === 0 || (raw[bytesN - 1]! & 0x7f) === 0) invalid('noncanonical top-up bits')
            const last = raw[bytesN - 1]!
            let marker = 0
            while (((last >> marker) & 1) === 0) marker++
            bitLength = bytesN * 8 - marker - 1
        }
        if (bitLength > 1023) invalid('cell bit length exceeds 1023')
        const all = [...raw].map((x) => x.toString(2).padStart(8, '0')).join('')
        const refs: number[] = []
        for (let j = 0; j < refsN; j++) refs.push(data[pos++]!)
        if (refs.some((r) => r <= i || r >= count)) invalid('BoC references must be valid and forward')
        cells.push({ bits: all.slice(0, bitLength), refs })
    }
    if (pos !== end) invalid('unexpected bytes after BoC cells')
    graph(cells, [0], 512, true)
    const [rootCell] = TonCell.fromBoc(data)
    if (rootCell.hash(0).toString('hex') !== cellInfo(cells)[0]!.hash)
        invalid('ordinary root representation mismatch')
    return cells
}

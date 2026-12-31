import { type Cell, decodeBoc } from './boc.ts'
import { supported } from './decode.ts'
import { type Cursor, dataBase, type Request, type Lookup } from './types.ts'

export function heap(input: Request) {
    const cells = new Map<number, Cell>()
    // Child-first structural names, independent of wire order and hashes.
    // Code and persistent data may both point at an empty cell.
    const names = new Map<string, number>(),
        representatives = new Map<number, number>()
    function add(hex: string, base: number) {
        const { cells: rows } = decodeBoc(hex)
        for (let i = rows.length - 1; i >= 0; i--) {
            const { bits, refs } = rows[i]
            const id = base + i,
                links = refs.map((x) => x + base)
            const key = bits + ':' + links.map((r) => representatives.get(r)!).join(',')
            if (!names.has(key)) names.set(key, id)
            representatives.set(id, names.get(key)!)
            cells.set(id, { bits, refs: links })
        }
    }
    add(input.codeBocHex, 0)
    add(input.dataBocHex, dataBase)
    function cell(id: number) {
        const c = cells.get(id)
        supported(c, 'Unbound cell ' + id)
        return c
    }
    function start(id: number): Cursor {
        const r = cell(id)
        return { cell: id, bit: 0, end: r.bits.length, ref: 0, refEnd: r.refs.length }
    }
    function take(s: Cursor, n: number): [bigint, Cursor] {
        supported(n >= 0 && s.bit + n <= s.end, 'Short slice in cell ' + s.cell + ' at bit ' + s.bit)
        const bits = cell(s.cell).bits.slice(s.bit, s.bit + n)
        return [BigInt('0b' + (bits || '0')), { ...s, bit: s.bit + n }]
    }
    function link(s: Cursor): [number, Cursor] {
        supported(s.ref < s.refEnd, 'Short reference list in cell ' + s.cell + ' at ref ' + s.ref)
        return [cell(s.cell).refs[s.ref], { ...s, ref: s.ref + 1 }]
    }
    return { start, cell, take, link, representatives }
}
export type Heap = ReturnType<typeof heap>

// Hashmap n X is a compressed binary trie. Traversing a fork consumes a
// key bit in addition to the HmLabel. A leaf retains the remaining slice.
export function search(
    h: Heap,
    root: number,
    key: bigint,
    width: 19 | 256,
    load: (id: number) => void
): Lookup {
    supported(key >= 0n && key < 1n << BigInt(width === 19 ? 18 : 256), 'Key outside the getter dictionary')
    const result: Lookup = { root, key: String(key), width, path: [], leaf: null }
    let id = root,
        left: number = width
    for (;;) {
        load(id)
        result.path.push(id)
        let s = h.start(id)
        const read = (n: number) => {
            const [value, next] = h.take(s, n)
            s = next
            return value
        }
        let length = 0,
            repeat: bigint | undefined
        if (read(1) === 0n) {
            while (read(1) === 1n) {
                length++
                supported(length <= left, 'Excess short dictionary label')
            }
        } else {
            if (read(1) === 1n) repeat = read(1)
            length = Number(read(32 - Math.clz32(left)))
        }
        supported(length <= left, 'Excess dictionary label')
        left -= length
        const mask = (1n << BigInt(length)) - 1n
        const label = repeat === undefined ? read(length) : repeat * mask
        if (label !== ((key >> BigInt(left)) & mask)) return result
        if (left === 0) {
            result.leaf = s
            return result
        }
        supported(s.bit === s.end && s.refEnd === 2, 'Malformed dictionary fork')
        left--
        id = h.cell(id).refs[Number((key >> BigInt(left)) & 1n)]
    }
}

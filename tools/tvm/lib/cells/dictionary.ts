import { Failure } from '../data.ts'
import type { Cell } from './boc.ts'

export type DictOp = 'DICTUSETREF' | 'DICTUGETREF' | 'DICTUMINREF' | 'DICTUMAXREF'
type Port = {
    cell: (id: number) => Cell
    load: (id: number) => void
    create: (cell: Cell, intermediate?: boolean) => number
}
type Result =
    { root: number } | { found: false } | { found: true; key: bigint; value: number } | { fault: 5 | 10 }

const unsupported = (message: string): never => {
    throw new Failure(2, 'UNSUPPORTED_PROFILE', message)
}
const last = (1n << 256n) - 1n

// Canonical HmLabel for a complete key. A mixed 256-bit key uses hml_long,
// uniform keys use hml_same and the two 1-bit keys use hml_short.
function label(width: number, key: bigint) {
    if (width === 1) return '010' + key
    if (key === 0n || key === last) return '11' + (key === 0n ? '0' : '1') + '100000000'
    return '10100000000' + key.toString(2).padStart(256, '0')
}

function singleton(width: number, bits: string) {
    if (width === 1 && /^010[01]$/.test(bits)) return BigInt(bits[3])
    if (width === 256) {
        if (bits === label(width, 0n)) return 0n
        if (bits === label(width, last)) return last
        if (/^10100000000[01]{256}$/.test(bits)) {
            const key = BigInt('0b' + bits.slice(11))
            if (key !== 0n && key !== last) return key
        }
    }
    return unsupported('Expected a canonical singleton label or a one-bit fork')
}

export function dictionary(
    op: DictOp,
    width: number,
    root: number | null,
    key: bigint,
    value: number,
    port: Port
): Result {
    const set = op === 'DICTUSETREF',
        get = op === 'DICTUGETREF'
    if (width < 0 || width > (set || get ? 1023 : 256)) return { fault: 5 }
    if (width !== 1 && width !== 256) unsupported('Unsupported dictionary width ' + width)
    if ((set || get) && (key < 0n || key >= 1n << BigInt(width))) return set ? { fault: 5 } : { found: false }
    const make = (bits: string, ...refs: number[]) => port.create({ bits, refs })
    const childCell = (id: number) => port.create({ bits: '00', refs: [id] }, true)
    const leaf = () => ({ root: make(label(width, key), value) })
    if (root === null) return set ? leaf() : { found: false }

    port.load(root)
    const r = port.cell(root)
    if (width === 1 && r.bits === '00') {
        if (r.refs.length !== 2) unsupported('Malformed dictionary fork')
        const bit = set || get ? Number(key) : op === 'DICTUMINREF' ? 0 : 1
        const child = r.refs[bit]
        port.load(child)
        const entry = port.cell(child)
        if (entry.bits !== '00') unsupported('Expected an empty short label on the child')
        if (entry.refs.length !== 1) return set ? unsupported('Malformed update leaf') : { fault: 10 }
        if (!set) return { found: true, key: BigInt(bit), value: entry.refs[0] }
        const refs = [...r.refs]
        refs[bit] = childCell(value)
        return { root: make('00', ...refs) }
    }
    const old = singleton(width, r.bits)
    if (get && key !== old) return { found: false }
    if (r.refs.length !== 1) return set ? unsupported('Malformed update leaf') : { fault: 10 }
    if (!set) return { found: true, key: old, value: r.refs[0] }
    if (key === old) return leaf()
    if (width === 256) unsupported('Splitting a 256-bit dictionary is outside cp0-cells-v1')
    const a = childCell(r.refs[0]),
        b = childCell(value)
    return { root: old === 0n ? make('00', a, b) : make('00', b, a) }
}

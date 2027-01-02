import { Failure } from '../data.ts'

export const ids = [
    'PUSHINT_4',
    'PUSHINT_8',
    'DUP',
    'SWAP',
    'DROP',
    'PUSHNULL',
    'PUSHREF',
    'PUSHREFSLICE',
    'PUSHREFCONT',
    'CTOS',
    'LDREF',
    'LDU',
    'ENDS',
    'NEWC',
    'STU',
    'STREF',
    'STSLICE',
    'ENDC',
    'SBITREFS',
    'EXECUTE',
    'CALLXARGS_1',
    'RET',
    'RETALT',
    'PUSHCTR',
    'POPCTR',
    'SAVECTR',
    'COMMIT',
    'THROW_SHORT',
    'TRY',
    'TUPLE',
    'INDEX',
    'UNTUPLE',
    'DICTUSETREF',
    'DICTUGETREF',
    'DICTUMINREF',
    'DICTUMAXREF'
] as const

export type Op = (typeof ids)[number] | 'implicit-jmpref' | 'implicit-ret'
export type Decoded = { id: Op; bits: string; args: number[]; refs: number[]; charge: number }
export type CodeCell = { bits: string; refs: number[] }

const unsupported = (reason: string): never => {
    throw new Failure(2, 'UNSUPPORTED_PROFILE', reason)
}
const invalid = (reason: string): never => {
    throw new Failure(2, 'INVALID_REQUEST', reason)
}

/** Decode one admitted CP0 instruction at bit/ref cursors; this is intentionally a closed profile. */
export function decode(cell: CodeCell, bit: number, ref: number): Decoded {
    if (!cell || typeof cell.bits !== 'string' || !/^[01]*$/.test(cell.bits))
        invalid('cell bits must be binary')
    if (!Array.isArray(cell.refs) || cell.refs.some((index) => !Number.isSafeInteger(index) || index < 0))
        invalid('cell refs must be nonnegative cell indices')
    if (!Number.isSafeInteger(bit) || bit < 0 || bit > cell.bits.length)
        invalid('bit cursor is outside code slice')
    if (!Number.isSafeInteger(ref) || ref < 0 || ref > cell.refs.length)
        invalid('ref cursor is outside code slice')

    if (bit === cell.bits.length) {
        if (ref < cell.refs.length)
            return { id: 'implicit-jmpref', bits: '', args: [], refs: [cell.refs[ref]!], charge: 10 }
        return { id: 'implicit-ret', bits: '', args: [], refs: [], charge: 5 }
    }

    let pos = bit
    const take = (width: number): number => {
        if (pos + width > cell.bits.length) unsupported(`truncated ${width}-bit field at bit ${pos}`)
        const value = Number.parseInt(cell.bits.slice(pos, pos + width), 2)
        pos += width
        return value
    }
    const peek = (width: number): number => {
        if (pos + width > cell.bits.length) unsupported(`truncated ${width}-bit opcode at bit ${pos}`)
        return Number.parseInt(cell.bits.slice(pos, pos + width), 2)
    }
    const finish = (id: Op, args: number[] = [], refs: number[] = []): Decoded => {
        const bits = cell.bits.slice(bit, pos)
        return { id, bits, args, refs, charge: 10 + bits.length }
    }
    const simple: Record<number, Op> = {
        0x01: 'SWAP',
        0x20: 'DUP',
        0x30: 'DROP',
        0x6d: 'PUSHNULL',
        0x88: 'PUSHREF',
        0x89: 'PUSHREFSLICE',
        0x8a: 'PUSHREFCONT',
        0xc8: 'NEWC',
        0xc9: 'ENDC',
        0xcc: 'STREF',
        0xce: 'STSLICE',
        0xd0: 'CTOS',
        0xd1: 'ENDS',
        0xd4: 'LDREF',
        0xd8: 'EXECUTE'
    }

    // PUSHINT_4 is the one admitted instruction whose opcode is only four bits.
    if (peek(4) === 0x7) {
        const nibble = take(8) & 15
        return finish('PUSHINT_4', [((nibble + 5) & 15) - 5])
    }

    const first = peek(8)
    if (first === 0x80) {
        take(8)
        const raw = take(8)
        return finish('PUSHINT_8', [raw >= 128 ? raw - 256 : raw])
    }
    if (first === 0xcb || first === 0xd3) {
        take(8)
        return finish(first === 0xcb ? 'STU' : 'LDU', [take(8) + 1])
    }
    if (first === 0xda) {
        take(8)
        const packed = take(8)
        return finish('CALLXARGS_1', [packed >> 4, packed & 15])
    }
    if (simple[first] !== undefined) {
        const id = simple[first]!
        take(8)
        if (id === 'PUSHREF' || id === 'PUSHREFSLICE' || id === 'PUSHREFCONT') {
            if (ref >= cell.refs.length) unsupported(`${id} is missing its code reference at ref ${ref}`)
            return finish(id, [], [cell.refs[ref]!])
        }
        return finish(id)
    }

    if (first === 0xd7) {
        if (peek(16) === 0xd74b) {
            take(16)
            return finish('SBITREFS')
        }
        unsupported(`unsupported d7 opcode at bit ${bit}`)
    }
    if (first === 0xdb) {
        const word = peek(16)
        const id = word === 0xdb30 ? 'RET' : word === 0xdb31 ? 'RETALT' : undefined
        if (id) {
            take(16)
            return finish(id)
        }
        unsupported(`unsupported db opcode at bit ${bit}`)
    }
    if (first === 0x6f) {
        const prefix = peek(12)
        const id =
            prefix === 0x6f0 ? 'TUPLE' : prefix === 0x6f1 ? 'INDEX' : prefix === 0x6f2 ? 'UNTUPLE' : undefined
        if (id === undefined) return unsupported(`unsupported 6f opcode at bit ${bit}`)
        take(12)
        return finish(id, [take(4)])
    }
    if (first === 0xed) {
        const prefix = peek(12)
        const id =
            prefix === 0xed4
                ? 'PUSHCTR'
                : prefix === 0xed5
                  ? 'POPCTR'
                  : prefix === 0xeda
                    ? 'SAVECTR'
                    : undefined
        if (id === undefined) return unsupported(`unsupported ed control opcode at bit ${bit}`)
        take(12)
        const register = take(4)
        if (register !== 4 && register !== 5) unsupported(`${id} only admits c4 and c5, got c${register}`)
        return finish(id, [register])
    }
    if (first === 0xf2) {
        const prefix = peek(10)
        if (prefix === 0x3c8) {
            take(10)
            return finish('THROW_SHORT', [take(6)])
        }
        if (peek(16) === 0xf2ff) {
            take(16)
            return finish('TRY')
        }
        unsupported(`unsupported f2 opcode at bit ${bit}`)
    }
    if (first === 0xf4 || first === 0xf8) {
        const word = peek(16)
        const dict: Record<number, Op> = {
            0xf40f: 'DICTUGETREF',
            0xf417: 'DICTUSETREF',
            0xf487: 'DICTUMINREF',
            0xf48f: 'DICTUMAXREF',
            0xf80f: 'COMMIT'
        }
        const id = dict[word]
        if (!id) unsupported(`unsupported ${first.toString(16)} opcode at bit ${bit}`)
        take(16)
        return finish(id)
    }

    return unsupported(`unsupported opcode ${first.toString(16).padStart(2, '0')} at bit ${bit}`)
}

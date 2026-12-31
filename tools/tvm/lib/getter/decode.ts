import { Failure } from '../data.ts'
import type { Cursor } from './types.ts'
import type { Cell } from './boc.ts'

// Immediate syntax is deliberately narrower than the catalogue. Inline code
// behind 9n and 8enn belongs to the instruction but does not increase its fee.
export const encodings = {
    SWAP: ['01'],
    XCHG_0I: ['06'],
    XCHG_IJ: ['1045', '1047', '1056'],
    XCHG_1I: ['12', '18'],
    DUP: ['20'],
    DROP: ['30'],
    NIP: ['31'],
    POP: ['32'],
    XCHG3: ['4104'],
    XCHG2: ['5003'],
    ROT: ['58'],
    BLKDROP: ['5f05', '5f07', '5f08'],
    BLKDROP2: ['6c12', '6c22'],
    NULLSWAPIFNOT: ['6fa1'],
    PUSHINT_4: ['70'],
    PUSHINT_LONG: ['8218e8d4a51000'],
    PUSHPOW2: ['8307'],
    PUSHCONT: ['8e11', '8e12'],
    PUSHCONT_SHORT: ['93', '9a', '9b'],
    MUL: ['a8'],
    MULDIV: ['a984'],
    MULDIVC: ['a986'],
    ABS: ['b60b'],
    SGN: ['b8'],
    GTINT: ['c2ff'],
    CTOS: ['d0'],
    ENDS: ['d1'],
    LDI: ['d207', 'd23f'],
    LDU: ['d31f', 'd33f'],
    LDREF: ['d4'],
    PLDI: ['d70a3f'],
    PLDU: ['d70b3f'],
    IFJMP: ['e0'],
    IFELSE: ['e2'],
    PUSHCTR: ['ed44'],
    CALLDICT: ['f001', 'f005', 'f025', 'f026', 'f03c', 'f0a2', 'f0b2'],
    LDDICT: ['f404'],
    PLDDICT: ['f405'],
    DICTUGET: ['f40e'],
    DICTPUSHCONST: ['f4a413'],
    DICTIGETJMPZ: ['f4bc'],
    LDGRAMS: ['fa00'],
    LDMSGADDR: ['fa40'],
    SETCP: ['ff00']
}
export type Op = keyof typeof encodings
export const ids = (Object.keys(encodings) as Op[]).sort()
const bits = (hex: string) =>
    BigInt('0x' + hex)
        .toString(2)
        .padStart(4 * hex.length, '0')
const patterns = ids.flatMap((id) => encodings[id].map((hex) => ({ id, hex, pattern: bits(hex) })))

export type Decoded = { id: Op; hex: string; costBits: number; span: number; arg: number }

export function supported(condition: unknown, reason: string): asserts condition {
    if (!condition) throw new Failure(2, 'UNSUPPORTED_PROFILE', reason)
}
export function decode(cell: Cell, pc: Cursor): Decoded | 'return' {
    const source = cell.bits.slice(pc.bit, pc.end)
    const here = ' at cell ' + pc.cell + ' bit ' + pc.bit + ' ref ' + pc.ref
    if (!source) {
        supported(pc.ref === pc.refEnd, 'Implicit JMPREF' + here)
        return 'return'
    }
    const p = patterns.find(({ pattern }) => source.startsWith(pattern))
    supported(p, 'Unsupported getter encoding ' + source.slice(0, 24) + here)
    const { id, hex, pattern } = p
    const arg = parseInt(hex.slice(-2), 16)
    const n = id === 'PUSHCONT_SHORT' ? arg & 15 : id === 'PUSHCONT' ? arg : 0
    const span = pattern.length + 8 * n
    supported(source.length >= span, 'Truncated inline continuation' + here)
    if (id === 'DICTPUSHCONST') supported(pc.ref < pc.refEnd, 'Missing dispatcher dictionary' + here)
    return {
        id,
        hex: BigInt('0b' + source.slice(0, span))
            .toString(16)
            .padStart(span / 4, '0'),
        costBits: id === 'PUSHINT_LONG' ? 13 : pattern.length,
        span,
        arg
    }
}

// The Lean adapter prints decoder names, including aliases. Check names and
// the complete word separately so neither a mnemonic nor a length is enough.
export function pretty(d: Decoded) {
    const { arg: n, id } = d
    switch (id) {
        case 'SWAP':
        case 'XCHG_0I':
            return 'XCHG_0 ' + n
        case 'XCHG_1I':
            return 'XCHG_1 ' + (n & 15)
        case 'XCHG_IJ':
            return 'XCHG ' + (n >> 4) + ',' + (n & 15)
        case 'XCHG3':
            return 'XCHG3 1,0,4'
        case 'XCHG2':
            return 'XCHG2 0,3'
        case 'DUP':
            return 'PUSH 0'
        case 'DROP':
        case 'NIP':
        case 'POP':
            return 'POP ' + (n & 15)
        case 'BLKDROP2':
            return id + ' ' + (n >> 4) + ',' + (n & 15)
        case 'BLKDROP':
        case 'CALLDICT':
        case 'SETCP':
        case 'DICTPUSHCONST':
            return id + ' ' + n
        case 'PUSHINT_4':
            return 'PUSHINT 0'
        case 'PUSHINT_LONG':
            return 'PUSHINT 1000000000000'
        case 'PUSHPOW2':
            return 'PUSHPOW2 8'
        case 'PUSHCONT':
        case 'PUSHCONT_SHORT':
            return 'PUSHCONT(bits=' + (d.span - d.costBits) + ',refs=0)'
        case 'GTINT':
            return 'GTINT -1'
        case 'LDI':
        case 'LDU':
        case 'PLDI':
        case 'PLDU':
            return id + ' ' + (n + 1)
        case 'PUSHCTR':
            return 'PUSHCTR 4'
        default:
            return id
    }
}

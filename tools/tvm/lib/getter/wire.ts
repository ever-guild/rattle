import { requireEvidence } from '../data.ts'
import { decodeBoc } from './boc.ts'

export const list = (items: string[]) => (items.length ? '[ ' + items.join(', ') + ' ]' : '[]')
export const definition = (name: string, type: string, value: string) =>
    'abbrev pub ' + name + ' : ' + type + '\n' + name + ' = ' + value + '\n'
export function groups<T>(rows: T[]) {
    const groups: T[][] = []
    for (let i = 0; i < rows.length; i += 16) groups.push(rows.slice(i, i + 16))
    return groups
}

// Split the original octets on descriptor boundaries. Do not recover wire
// bytes from the decoded cells or substitute an equivalent BoC ordering.
export function segments(hex: string) {
    const raw = Buffer.from(hex, 'hex')
    const w = raw[4],
        o = raw[5]
    let pos = 6 + 4 * w + o
    const header = raw.subarray(0, pos)
    const body: Buffer[] = []
    for (let i = 0; i < raw.readUIntBE(6, w); i++) {
        const end = pos + 2 + Math.ceil(raw[pos + 1] / 2) + w * raw[pos]
        requireEvidence(end <= raw.length, 'Short cell segment')
        body.push(raw.subarray(pos, end))
        pos = end
    }
    requireEvidence(pos === raw.length, 'Unbound bytes after cells')
    return { header, body: groups(body) }
}

export function book(hex: string) {
    const { cells } = decodeBoc(hex)
    const { header, body } = segments(hex)
    const part = (x: Buffer) => '(' + x.length + ', ' + BigInt('0x' + x.toString('hex')) + ')'
    const bytes = '(' + part(header) + ', ' + list(body.map((g) => list(g.map(part)))) + ')'
    const rows = list(
        groups(cells).map((g) =>
            list(
                g.map(
                    (r) =>
                        'H.row ' +
                        r.bits.length +
                        ' ' +
                        BigInt('0b' + (r.bits || '0')) +
                        ' ' +
                        list(r.refs.map(String))
                )
            )
        )
    )
    return [
        'from std.List use [], ◌∷◌',
        'from std.Bool use true',
        'from std.Path use refl, ◌≡◌',
        'use tvm.GetterHeap as H',
        '',
        definition('wire', 'H.Wire', bytes),
        definition('book', 'H.Book', rows),
        'pub checked : (H.valid book ≡ true) × (H.serialize book ≡ wire)',
        'checked = (refl, refl)',
        ''
    ].join('\n')
}

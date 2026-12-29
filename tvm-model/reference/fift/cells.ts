import { requireEvidence } from '../../../tools/tvm/lib/data.ts'
import { fits } from '../../../tools/tvm/lib/profile.ts'

export type ProjectedValue =
    | { int: string }
    | { null: true }
    | { cell: string }
    | { slice: string }
    | { builder: string }
    | { tuple: ProjectedValue[] }

const MAX_TUPLE_DEPTH = 64

function value(token: string, depth = 0): ProjectedValue {
    requireEvidence(depth <= MAX_TUPLE_DEPTH, 'Fift tuple depth exceeded')
    if (token === 'null') return { null: true }
    const integer = /^int:(0|-?[1-9][0-9]{0,77})$/.exec(token)?.[1]
    if (integer !== undefined) {
        requireEvidence(fits(BigInt(integer)), 'Invalid Fift integer')
        return { int: integer }
    }
    for (const tag of ['cell', 'slice', 'builder'] as const) {
        const hex = new RegExp(`^${tag}:([0-9a-f]{64})$`).exec(token)?.[1]
        if (hex !== undefined) {
            if (tag === 'cell') return { cell: hex }
            if (tag === 'slice') return { slice: hex }
            return { builder: hex }
        }
    }

    // The donor's val>$ emits tuple[n]{v0,v1,...}; nested tuples use the same
    // grammar recursively. Parse separators structurally so commas inside a
    // nested tuple cannot be mistaken for outer tuple elements.
    const header = /^tuple\[(0|[1-9][0-9]*)\]\{/.exec(token)
    requireEvidence(header, 'Invalid Fift stack value')
    const count = Number(header[1])
    requireEvidence(Number.isSafeInteger(count) && count <= 1024, 'Invalid Fift tuple count')
    let pos = header[0].length
    const values: ProjectedValue[] = []
    for (let i = 0; i < count; i++) {
        const start = pos
        let brackets = 0
        let braces = 0
        while (pos < token.length) {
            const ch = token[pos]
            if (ch === '[') brackets++
            else if (ch === ']') brackets--
            else if (ch === '{') braces++
            else if (ch === '}') {
                if (braces === 0 && brackets === 0) break
                braces--
            } else if (ch === ',' && brackets === 0 && braces === 0) break
            pos++
        }
        requireEvidence(pos > start, 'Malformed Fift tuple element')
        values.push(value(token.slice(start, pos), depth + 1))
        if (i + 1 < count) {
            requireEvidence(token[pos] === ',', 'Malformed Fift tuple separator')
            pos++
        }
    }
    requireEvidence(token[pos] === '}' && pos === token.length - 1, 'Malformed Fift tuple terminator')
    return { tuple: values }
}

export function readCellsFift(stdout: string) {
    const fields = new Map<string, string>()
    const stack: ProjectedValue[] = []
    const lines = stdout.replace(/\n$/, '').split('\n')
    for (const line of lines) {
        const [name, raw, ...rest] = line.split('\t')
        if (name === 'STACK') {
            requireEvidence(rest.length === 1 && raw === String(stack.length), 'Invalid Fift stack index')
            stack.push(value(rest[0]))
            continue
        }
        requireEvidence(
            ['EXIT', 'GAS', 'C4', 'C5', 'DEPTH'].includes(name) &&
                !fields.has(name) &&
                rest.length === 0 &&
                raw?.length,
            'Duplicate or malformed Fift field'
        )
        fields.set(name, raw)
    }

    const get = (name: string, format: RegExp) => {
        const item = fields.get(name)
        requireEvidence(item !== undefined && format.test(item), 'Invalid Fift ' + name)
        return item
    }
    const unsigned = /^(0|[1-9][0-9]*)$/
    const hash = /^[0-9a-f]{64}$/
    const exitCode = Number(get('EXIT', /^(0|-?[1-9][0-9]*)$/))
    requireEvidence(Number.isSafeInteger(exitCode) && fields.size === 5, 'Invalid Fift fields')
    requireEvidence(get('DEPTH', unsigned) === String(stack.length), 'Invalid Fift stack depth')
    return {
        exitCode,
        gasConsumed: get('GAS', unsigned),
        stack: stack.reverse(),
        c4Hash: get('C4', hash),
        c5Hash: get('C5', hash),
        committed: 'unobserved' as const
    }
}

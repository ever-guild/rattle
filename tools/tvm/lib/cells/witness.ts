import { CheckFailure } from '../consumer.ts'
import { requireEvidence } from '../data.ts'
import { decodeBoc, type Cell } from './boc.ts'
import { validateOutcome, validateRequest, validateTrace } from './validate.ts'
import type { Candidate, Control, Cursor, Event, Frame, Item, Observation, Request, State } from './types.ts'
import type { Decoded } from './decode.ts'

const list = (xs: string[]) => (xs.length ? '[ ' + xs.join(', ') + ' ]' : '[]')
const option = (n: number | null) => (n === null ? 'none' : '(some ' + n + ')')
const pair = (p: { c4: number; c5: number } | null) =>
    p === null ? 'none' : 'some (' + p.c4 + ', ' + p.c5 + ')'
const integer = (raw: string | number) =>
    BigInt(raw) < 0n ? '(I.neg_succ ' + (-1n - BigInt(raw)) + ')' : '(I.of_nat ' + raw + ')'
const row = (c: Cell) =>
    'H.row ' + c.bits.length + ' ' + BigInt('0b' + (c.bits || '0')) + ' ' + list(c.refs.map(String))
const cursor = (c: Cursor) => '(H.at ' + c.cell + ' ' + c.bit + ' ' + c.ref + ')'
function item(x: Item) {
    if ('int' in x) return 'S.number ' + integer(x.int)
    if ('null' in x) return 'S.absent'
    if ('cell' in x) return 'S.cell ' + x.cell
    if ('builder' in x) return 'S.builder (' + row(x.builder) + ')'
    if ('slice' in x) return 'S.slice ' + cursor(x.slice)
    if ('tuple' in x) return 'S.tuple ' + x.tuple
    return 'S.cont ' + cursor(x.cont)
}
const stack = (items: Item[]) => list(items.toReversed().map(item))
function control(c: Control) {
    if ('code' in c) return 'S.code ' + cursor(c.code)
    if ('quit' in c) return 'S.quit ' + c.quit
    if ('halted' in c) return 'S.halted ' + integer(c.halted)
    return 'S.handler'
}
function frame(f: Frame) {
    const saved = f.c2 === 'keep' ? 'none' : '(some ' + option(f.c2) + ')'
    return [
        'S.frame',
        cursor(f.code),
        stack(f.saved),
        option(f.nargs),
        option(f.c0),
        saved,
        option(f.c4),
        option(f.c5)
    ].join(' ')
}
function state(s: State) {
    return (
        'record { cc = ' +
        control(s.cc) +
        '; stack = ' +
        stack(s.stack) +
        '; heap = heap' +
        s.cellCount +
        '; frames = frames' +
        s.frameCount +
        '; tuples = tuples' +
        s.tupleCount +
        '; c0 = ' +
        option(s.c0) +
        '; c2 = ' +
        option(s.c2) +
        '; c4 = ' +
        s.c4 +
        '; c5 = ' +
        s.c5 +
        '; loaded = ' +
        list(s.loaded.map(String)) +
        '; paid = ' +
        s.paid +
        '; commits = ' +
        s.commits +
        '; saved = ' +
        pair(s.committedState) +
        ' }'
    )
}
function view(o: Observation) {
    return (
        'some (record { raw = ' +
        integer(o.vmRaw) +
        '; visible = ' +
        integer(o.exitCode) +
        '; consumed = ' +
        o.gasConsumed +
        '; remaining = ' +
        integer(o.gasRemaining) +
        '; stack = ' +
        stack(o.stack) +
        '; cells = ' +
        list(o.cells.map(row)) +
        '; tuples = ' +
        list(o.tuples.map((t) => list(t.map(item)))) +
        '; live4 = ' +
        o.liveC4 +
        '; live5 = ' +
        o.liveC5 +
        '; committed = ' +
        pair(o.committedState) +
        '; commits = ' +
        o.commits +
        ' })'
    )
}

function operation(d: Decoded) {
    const [a, b] = d.args,
        [r] = d.refs
    const names: Record<Decoded['id'], string> = {
        PUSHINT_4: 'tiny ' + ((a + 16) % 16),
        PUSHINT_8: 'signed ' + ((a + 256) % 256),
        DUP: 'dup',
        SWAP: 'swap',
        DROP: 'drop-one',
        PUSHNULL: 'null',
        PUSHREF: 'ref-cell ' + r,
        PUSHREFSLICE: 'ref-slice ' + r,
        PUSHREFCONT: 'ref-code ' + r,
        CTOS: 'convert',
        LDREF: 'load-ref',
        LDU: 'load-uint ' + a,
        ENDS: 'ends',
        NEWC: 'new',
        STU: 'store-uint ' + a,
        STREF: 'store-ref',
        STSLICE: 'store-slice',
        ENDC: 'finish',
        SBITREFS: 'size',
        EXECUTE: 'execute',
        CALLXARGS_1: 'call ' + a + ' ' + b,
        RET: 'ret',
        RETALT: 'alt',
        PUSHCTR: 'push-reg ' + a,
        POPCTR: 'pop-reg ' + a,
        SAVECTR: 'save-reg ' + a,
        COMMIT: 'commit-data',
        THROW_SHORT: 'throw ' + a,
        TRY: 'attempt',
        TUPLE: 'make-tuple ' + a,
        INDEX: 'index ' + a,
        UNTUPLE: 'unpack ' + a,
        DICTUSETREF: 'set',
        DICTUGETREF: 'get',
        DICTUMINREF: 'minimum',
        DICTUMAXREF: 'maximum',
        'implicit-jmpref': 'jump ' + r,
        'implicit-ret': 'return'
    }
    return 'D.' + names[d.id]
}

function ticket(e: Event, s: State) {
    if (!e.instruction) return 'T.close'
    requireEvidence('code' in s.cc, 'Instruction has no code cursor')
    const p = s.cc.code,
        d = e.instruction
    const next = cursor({ cell: p.cell, bit: p.bit + d.bits.length, ref: p.ref + d.refs.length })
    return (
        'T.instruction (record { op = ' +
        operation(d) +
        '; cost = ' +
        d.charge +
        '; next = ' +
        next +
        ' }) ' +
        option(e.exception)
    )
}

function define(name: string, type: string, body: string) {
    return 'abbrev pub ' + name + ' : ' + type + '\n' + name + ' = ' + body
}

const imports = `from Prim.Native.Nat use ℕ
from std.List use List, [], ◌∷◌
from std.Option use Option, some, none
from std.Path use refl
use native.Int as I
use tvm.CellHeap as H
use tvm.CellState as S
use tvm.CellDecode as D
use tvm.CellStep as T
use tvm.CellRun as R
use TvmConsumer.Cells as Q`

// A per-state equation prevents long computations from becoming one giant
// normalization problem. Q.follow connects adjacent equations by full states.
export function literal(candidate: Candidate): string {
    const { input, trace: t, outcome: o } = candidate
    validateRequest(input)
    validateTrace(t)
    validateOutcome(o)
    const n = t.events.length,
        first = t.states[0]
    requireEvidence(
        n <= input.fuel && n + 1 === t.states.length && 'code' in first.cc && o.kind !== 'unsupported',
        'Not a complete trace or fuel prefix'
    )
    const blocks = [
        imports,
        define('bytes', 'List ℕ', list([...Buffer.from(input.codeBocHex, 'hex')].map(String))),
        define('rows', 'H.Heap', list(decodeBoc(input.codeBocHex).map(row))),
        define('args', 'S.Stack', stack(input.stack))
    ]
    for (const count of new Set(t.states.map((s) => s.cellCount)))
        blocks.push(define('heap' + count, 'H.Heap', list(t.cells.slice(0, count).map(row))))
    for (const count of new Set(t.states.map((s) => s.frameCount)))
        blocks.push(define('frames' + count, 'List S.Frame', list(t.frames.slice(0, count).map(frame))))
    for (const count of new Set(t.states.map((s) => s.tupleCount)))
        blocks.push(
            define(
                'tuples' + count,
                'List S.Stack',
                list(t.tuples.slice(0, count).map((xs) => list(xs.map(item))))
            )
        )
    for (const [i, s] of t.states.entries()) blocks.push(define('s' + i, 'S.State', state(s)))
    blocks.push(define('expected', 'Option R.View', o.kind === 'halt' ? view(o) : 'none'))
    const l = input.gasLimit,
        fuel = input.fuel
    const runs = (i: number) => 'R.Runs ' + l + ' ' + (fuel - i) + ' s' + i + ' path' + i + ' s' + n
    const end = o.kind === 'halt' ? '(R.halt {n = ' + integer(o.exitCode) + '} refl)' : 'R.cutoff'
    blocks.push(
        define('path' + n, 'R.Trace', '[]'),
        'run' + n + ' : ' + runs(n) + '\nrun' + n + ' = R.stop ' + end
    )
    for (let i = n - 1; i >= 0; i--) {
        const id = i + 1
        blocks.push(
            define('e' + i, 'T.Ticket', ticket(t.events[i], t.states[i])),
            define('path' + i, 'R.Trace', '(e' + i + ', s' + id + ') ∷ path' + id),
            'run' +
                i +
                ' : ' +
                runs(i) +
                '\nunfolding I.computes\nrun' +
                i +
                ' = Q.follow ' +
                l +
                ' ' +
                (fuel - id) +
                ' s' +
                i +
                ' s' +
                id +
                ' s' +
                n +
                ' e' +
                i +
                ' path' +
                id +
                ' refl run' +
                id
        )
    }
    const args = fuel + ' ' + l + ' bytes rows args s0 path0 s' + n + ' expected'
    blocks.push(
        'pub checked : Q.Claim Q.cp0-cells-v1 19 Q.oracle60-v1 ' +
            args +
            '\nunfolding I.computes\nchecked = Q.instantiate ' +
            args +
            ' (refl, refl, (heap' +
            first.cellCount +
            ', ' +
            first.cc.code.cell +
            ', refl, refl)) run0 refl'
    )
    return blocks.join('\n\n') + '\n'
}

// Parse the actual input terms back without invoking the source renderer.
export function checkInput(source: string, input: Request) {
    function items(name: string) {
        const statements = source.split('\n').filter((line) => line.startsWith(name + ' = '))
        requireEvidence(statements.length === 1, 'Missing or duplicate ' + name)
        const rhs = statements[0].slice(name.length + 3)
        if (rhs === '[]') return []
        requireEvidence(rhs.startsWith('[ ') && rhs.endsWith(' ]'), 'Invalid ' + name)
        return rhs.slice(2, -2).split(', ')
    }
    const hex = items('bytes')
        .map((x) => {
            requireEvidence(
                Number.isInteger(Number(x)) && Number(x) >= 0 && Number(x) < 256 && String(Number(x)) === x,
                'Invalid byte'
            )
            return Number(x).toString(16).padStart(2, '0')
        })
        .join('')
    const values = items('args')
        .reverse()
        .map((x) => {
            if (x === 'S.absent') return null
            const m = /^S\.number \(I\.(of_nat|neg_succ) (0|[1-9][0-9]*)\)$/.exec(x)
            requireEvidence(m, 'Invalid stack literal')
            return m[1] === 'of_nat' ? m[2] : String(-1n - BigInt(m[2]))
        })
    if (
        hex !== input.codeBocHex ||
        values.length !== input.stack.length ||
        input.stack.some((v, i) => ('int' in v ? v.int : null) !== values[i])
    )
        throw new CheckFailure('consumer', 3, 'Wrong input literal for ' + input.case)
}

const product = (terms: string[], separator: string): string => {
    if (terms.length === 1) return terms[0]
    const cut = Math.floor(terms.length / 2)
    return (
        '(' + product(terms.slice(0, cut), separator) + separator + product(terms.slice(cut), separator) + ')'
    )
}

export function instances(cases: Candidate[]) {
    requireEvidence(cases.length >= 1 && cases.length <= 256, 'Invalid cells batch size')
    const generated: Record<string, string> = {}
    const imports = ['use TvmConsumer.Cells as Q'],
        claims: string[] = [],
        proofs: string[] = []
    for (const [i, c] of cases.entries()) {
        const name = 'CellCase' + i,
            alias = 'C' + i
        const src = literal(c)
        checkInput(src, c.input)
        generated[name] = src
        imports.push('use TvmConsumer.' + name + ' as ' + alias)
        const args = ['bytes', 'rows', 'args', 's0', 'path0', 's' + c.trace.events.length, 'expected']
        claims.push(
            [
                'Q.Claim Q.cp0-cells-v1 19 Q.oracle60-v1',
                c.input.fuel,
                c.input.gasLimit,
                ...args.map((x) => alias + '.' + x)
            ].join(' ')
        )
        proofs.push(alias + '.checked')
    }
    generated.CellBatch =
        imports.join('\n') +
        '\n\npub checked : ' +
        product(claims, ' × ') +
        '\nchecked = ' +
        product(proofs, ', ') +
        '\n'
    return generated
}

export const batchRoot = 'TvmConsumer.CellBatch.checked'
export function checkProduct(type: string, cases: Candidate[]) {
    const atoms = type.replace(/[()]/g, '').split(' × ')
    if (atoms.length !== cases.length) throw new CheckFailure('core', 3, 'Missing cell program')
    for (const [i, c] of cases.entries()) {
        const prefix = '"TvmConsumer.Cells.',
            file = '"TvmConsumer.CellCase' + i + '.'
        const nat = '\\nat '
        const expected = [
            prefix + 'Claim"',
            prefix + 'cp0-cells-v1"',
            nat + 19,
            prefix + 'oracle60-v1"',
            nat + c.input.fuel,
            nat + c.input.gasLimit,
            file + 'bytes"',
            file + 'rows"',
            file + 'args"',
            file + 's0"',
            file + 'path0"',
            file + 's' + c.trace.events.length + '"',
            file + 'expected"'
        ].join(' ')
        if (atoms[i] !== expected)
            throw new CheckFailure('core', 3, 'Different cell claim for ' + c.input.case)
    }
}

import { CheckFailure } from '../consumer.ts'
import { images } from './corpus.ts'
import type { Candidate, Cursor, Event, Item, Observation, State } from './types.ts'

export function reject(message: string): never {
    throw new CheckFailure('core', 3, message)
}
const nat = (n: number | string | bigint) => '\\nat ' + n
const ref = (name: string) => '"TvmConsumer.Getter' + name + '"'
const q = (name: string) => '"TvmConsumer.Getters.' + name + '"'
const ctor = (name: string) => '"tvm.Getter' + name + '"'
const rec = (v: Record<string, string>) =>
    'record {' +
    Object.entries(v)
        .map(([k, x]) => k + ' = ' + x)
        .join('; ') +
    '}'
const cons = '"std.List.Defs.◌∷◌" '
const nil = '"std.List.Defs.[]"'
const list = (xs: string[]) => [...xs.map((x) => cons + x), nil].join(' ')
const some = (v: string) => '"std.Option.some" ' + v
const none = '"std.Option.none"'
const int = (x: string | number) =>
    BigInt(x) < 0n
        ? '"native.Int.Defs.neg_succ" ' + nat(-BigInt(x) - 1n)
        : '"native.Int.Defs.of_nat" ' + nat(x)
const bytes = (length: number, value: bigint) => rec({ 0: nat(length), 1: nat(value) })

// Walk the printed length/value pairs in wire order and compare the
// resulting bytes directly. The renderer's row splitter is not used here.
function checkWire(literal: string, hex: string) {
    const words: string[] = []
    let actual = ''
    for (const m of literal.matchAll(/record \{0 = \\nat (\d+); 1 = \\nat (\d+)\}/g)) {
        const n = Number(m[1]),
            value = BigInt(m[2])
        if (!Number.isInteger(n) || n < 1 || n > 138 || value >= 1n << BigInt(8 * n))
            reject('Invalid wire length or payload')
        words.push(bytes(n, value))
        actual += value.toString(16).padStart(2 * n, '0')
    }
    const header = words.shift(),
        body: string[] = []
    for (let i = 0; i < words.length; i += 16) body.push(list(words.slice(i, i + 16)))
    if (!header || actual !== hex || literal !== rec({ 0: header, 1: list(body) }))
        reject('Different getter wire literal')
}

function cursor(x: Cursor) {
    return [ctor('Heap.at'), ...[x.cell, x.bit, x.end, x.ref, x.refEnd].map(nat)].join(' ')
}
function item(x: Item) {
    if ('int' in x) return ctor('State.number') + ' ' + int(x.int)
    if ('null' in x) return ctor('State.absent')
    if ('cell' in x) return ctor('State.cell') + ' ' + nat(x.cell)
    if ('slice' in x) return ctor('State.slice') + ' ' + cursor(x.slice)
    return ctor('State.cont') + ' ' + cursor(x.cont)
}
function state(s: State) {
    const pc =
        typeof s.pc === 'string'
            ? ctor(s.pc === 'quit' ? 'State.quit' : 'State.halted')
            : ctor('State.code') + ' ' + cursor(s.pc)
    return rec({
        pc,
        stack: list(s.stack.toReversed().map(item)),
        frames: list(s.returns.toReversed().map(cursor)),
        meter: rec({ paid: nat(s.paid), loaded: list(s.loaded.toReversed().map(nat)) })
    })
}
function event(e: Event) {
    const d = e.instruction,
        l = e.lookup
    if (d === 'return' || d === 'halt') {
        if (l !== null) reject('Unexpected lookup')
        return ctor('Step.' + (d === 'return' ? 'leave' : 'close'))
    }
    const word = rec({ bits: nat(BigInt('0x' + d.hex)), span: nat(d.span), charged: nat(d.costBits) })
    const probe = l
        ? some(
              rec({
                  root: nat(l.root),
                  key: nat(l.key),
                  width: nat(l.width),
                  result: rec({ path: list(l.path.map(nat)), leaf: l.leaf ? some(cursor(l.leaf)) : none })
              })
          )
        : none
    return [ctor('Step.instruction'), word, probe].join(' ')
}
const stack = (items: string[]) => list(items.toReversed().map((x) => item({ int: x })))
function view(o: Observation) {
    return some(
        rec({
            raw: int(o.vmRaw),
            visible: int(o.exitCode),
            consumed: nat(o.gasConsumed),
            remaining: int(o.gasRemaining),
            stack: stack(o.stack),
            committed: o.committed
                ? some(rec({ 0: ctor('Run.' + o.c4 + '-root'), 1: ctor('Run.' + o.c5 + '-root') }))
                : none
        })
    )
}

// Compare every case to the core's constructor output, independently of
// the source syntax. All referenced constructors have fixed arities.
export function readback(type: string, values: Map<string, string>, cases: Candidate[]) {
    const atoms = type.replace(/[()]/g, '').split(' × ')
    if (atoms.length !== cases.length) reject('Different getter batch size')
    const get = (name: string) =>
        values.get(name)?.replace(/[()]/g, '') ?? reject('Missing getter literal ' + name)
    const same = (name: string, expected: string) => {
        if (get(name) !== expected) reject('Different core literal ' + name)
    }
    const tables = images(),
        fields: Record<string, string> = {}
    for (const [i, [k, hex]] of Object.entries(tables).entries()) {
        const name = 'Wire' + i + '.wire'
        checkWire(get(name), hex)
        fields[k] = ref(name)
    }
    same('Images.images', rec(fields))
    for (const [i, c] of cases.entries()) {
        const { input: x, trace: t, outcome: o } = c
        const base = 'Case' + i + '.',
            n = t.events.length
        const term = (k: string) => ref(base + k)
        const code = (x.build === 'func' ? 0 : 2) + (x.account === 'master' ? 1 : 0)
        const data = { supplier: 4, borrower: 5, master: 6 }[x.account]
        if (Object.values(tables)[code] !== x.codeBocHex || Object.values(tables)[data] !== x.dataBocHex)
            reject('Wrong program or account data for ' + x.case)
        const expected = [
            q('Claim'),
            q(x.profile),
            ref('Images.images'),
            q(x.build),
            nat(x.globalVersion),
            q(x.environment),
            q(x.account),
            nat(BigInt('0x' + x.address.slice(2))),
            nat(x.balance),
            nat(x.fuel),
            nat(x.gasLimit),
            nat(x.methodId),
            term('args'),
            ref('Wire' + code + '.wire'),
            ref('Wire' + data + '.wire'),
            term('heap'),
            term('s0'),
            term('path0'),
            term('s' + n),
            term('expected')
        ].join(' ')
        if (atoms[i] !== expected) reject('Different getter claim for ' + x.case)
        same(base + 'heap', rec({ code: ref('Wire' + code + '.book'), store: ref('Wire' + data + '.book') }))
        same(base + 'args', stack(x.args))
        same(base + 'expected', o.kind === 'halt' ? view(o) : none)
        same(base + 'path' + n, nil)
        for (const [j, s] of t.states.entries()) same(base + 's' + j, state(s))
        for (const [j, e] of t.events.entries()) {
            if (e.index !== j || e.charge !== t.states[j + 1].paid - t.states[j].paid)
                reject('Different getter event index or debit')
            same(base + 'e' + j, event(e))
            same(
                base + 'path' + j,
                cons + rec({ 0: term('e' + j), 1: term('s' + (j + 1)) }) + ' ' + term('path' + (j + 1))
            )
        }
    }
}

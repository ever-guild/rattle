import { images } from './corpus.ts'
import { requireEvidence } from '../data.ts'
import { book, definition, list } from './wire.ts'
import type { Candidate, Cursor, Event, Item, Observation, State } from './types.ts'

const integer = (s: string | number) =>
    BigInt(s) < 0n ? '(I.neg_succ ' + (-1n - BigInt(s)) + ')' : '(I.of_nat ' + s + ')'
const cursor = (p: Cursor) => `(H.at ${p.cell} ${p.bit} ${p.end} ${p.ref} ${p.refEnd})`
function item(x: Item) {
    if ('int' in x) return 'S.number ' + integer(x.int)
    if ('cell' in x) return 'S.cell ' + x.cell
    if ('slice' in x) return 'S.slice ' + cursor(x.slice)
    if ('cont' in x) return 'S.cont ' + cursor(x.cont)
    return 'S.absent'
}
const numbers = (vs: string[]) => list(vs.toReversed().map((x) => 'S.number ' + integer(x)))

function state(s: State) {
    const pc = s.pc === 'halt' ? 'S.halted' : s.pc === 'quit' ? 'S.quit' : 'S.code ' + cursor(s.pc)
    const stack = list(s.stack.toReversed().map(item))
    const frames = list(s.returns.toReversed().map(cursor))
    const loaded = list(s.loaded.toReversed().map(String))
    return `record { pc = ${pc}; stack = ${stack}; frames = ${frames}; meter = record { paid = ${s.paid}; loaded = ${loaded} } }`
}

function ticket(e: Event) {
    const { instruction: d, lookup: p } = e
    if (d === 'return') return 'T.leave'
    if (d === 'halt') return 'T.close'
    const word = `record { bits = ${BigInt('0x' + d.hex)}; span = ${d.span}; charged = ${d.costBits} }`
    let probe = 'none'
    if (p) {
        const path = list(p.path.map(String))
        const leaf = p.leaf ? 'some ' + cursor(p.leaf) : 'none'
        probe = `(some (record { root = ${p.root}; key = ${p.key}; width = ${p.width}; result = record { path = ${path}; leaf = ${leaf} } }))`
    }
    return `T.instruction (${word}) ${probe}`
}

function view(o: Observation) {
    const snapshot = o.committed ? `some (R.${o.c4}-root, R.${o.c5}-root)` : 'none'
    return `some (record { raw = ${integer(o.vmRaw)}; visible = ${integer(o.exitCode)}; consumed = ${o.gasConsumed}; remaining = ${integer(o.gasRemaining)}; stack = ${numbers(o.stack)}; committed = ${snapshot} })`
}

const imports = `from std.List use [], ◌∷◌
from std.Option use Option, some, none
from std.Path use refl
use native.Int as I
use tvm.Values as V
use tvm.GetterHeap as H
use tvm.GetterState as S
use tvm.GetterStep as T
use tvm.GetterRun as R
use TvmConsumer.Getters as Q
use TvmConsumer.GetterImages as F`

const selectors: Record<string, string> = {
    supplier: 'supply',
    borrower: 'borrow',
    missing: 'missing',
    'supply-round': 'supply-round',
    'borrow-round': 'borrow-round',
    totals: 'totals'
}

export function literal(c: Candidate, code: string, data: string) {
    const { input, trace: t, outcome: o } = c
    const n = t.events.length,
        { gasLimit: l, fuel } = input
    requireEvidence(n <= fuel && t.states.length === n + 1 && o.kind !== 'unsupported', 'Not a getter run')
    const blocks = [
        imports,
        `use TvmConsumer.${code} as P`,
        `use TvmConsumer.${data} as D`,
        '',
        definition('heap', 'H.Heap', 'record { code = P.book; store = D.book }'),
        definition('args', 'S.Stack', numbers(input.args)),
        ...t.states.map((s, i) => definition('s' + i, 'S.State', state(s))),
        definition('expected', 'Option R.View', o.kind === 'halt' ? view(o) : 'none')
    ]
    const runs = (i: number) => `R.Runs heap ${l} ${fuel - i} s${i} path${i} s${n}`
    const end = o.kind === 'halt' ? '(R.halt refl)' : 'R.cutoff'
    blocks.push(
        definition('path' + n, 'R.Trace', '[]'),
        `run${n} : ${runs(n)}
run${n} = R.stop ${end}
`
    )
    // Each link must reduce from the full state named in the preceding
    // equation. A changed dictionary path or frame invalidates its link.
    for (let i = n - 1; i >= 0; i--) {
        const j = i + 1
        blocks.push(
            definition('e' + i, 'T.Ticket', ticket(t.events[i])),
            definition('path' + i, 'R.Trace', `(e${i}, s${j}) ∷ path${j}`),
            `run${i} : ${runs(i)}
unfolding I.computes V.MIN V.MAX
run${i} = Q.follow heap ${l} ${fuel - j} s${i} s${j} s${n} e${i} path${j} refl run${j}
`
        )
    }
    const call = 'Q.' + selectors[input.case.slice(5)]
    const args = `Q.${input.account} ${BigInt('0x' + input.address.slice(2))} ${input.balance} ${fuel} ${l} ${input.methodId}`
    const indices = `${args} args P.wire D.wire heap s0 path0 s${n} expected`
    blocks.push(`pub checked : Q.Claim Q.${input.profile} F.images Q.${input.build} ${input.globalVersion} Q.${input.environment} ${indices}
unfolding I.computes
checked = Q.instantiate F.images Q.${input.build} ${indices}
    (refl, refl, refl, refl, ${call}, refl, refl, P.checked, D.checked, refl) run0 refl
`)
    return blocks.join('\n')
}

function product(items: string[], sep: string): string {
    if (items.length === 1) return items[0]
    const cut = Math.floor(items.length / 2)
    return '(' + product(items.slice(0, cut), sep) + sep + product(items.slice(cut), sep) + ')'
}

export const batchRoot = 'TvmConsumer.GetterBatch.checked'
export function mountedImages() {
    const generated: Record<string, string> = {}
    const wires = new Map<string, string>()
    const uses = ['use TvmConsumer.Getters as Q']
    function wire(hex: string) {
        const known = wires.get(hex)
        if (known) return known
        const name = 'GetterWire' + wires.size
        generated[name] = book(hex)
        uses.push(`use TvmConsumer.${name} as W${wires.size}`)
        wires.set(hex, name)
        return name
    }
    const fields = Object.entries(images()).map(
        ([k, hex]) => k + ' = ' + wire(hex).replace('GetterWire', 'W') + '.wire'
    )
    generated.GetterImages =
        uses.join('\n') + '\n\n' + definition('images', 'Q.Images', 'record { ' + fields.join('; ') + ' }')
    uses.push('use TvmConsumer.GetterImages as F')
    return { generated, wire, uses }
}
export function instances(cases: Candidate[]) {
    requireEvidence(cases.length >= 1 && cases.length <= 12, 'Invalid getter batch size')
    const { generated, wire, uses } = mountedImages()
    const claims: string[] = [],
        proofs: string[] = []
    for (const [i, c] of cases.entries()) {
        const { input: x } = c
        const code = wire(x.codeBocHex),
            data = wire(x.dataBocHex)
        const name = 'GetterCase' + i,
            a = 'C' + i
        generated[name] = literal(c, code, data)
        uses.push(`use TvmConsumer.${name} as ${a}`)
        const program = code.replace('GetterWire', 'W'),
            store = data.replace('GetterWire', 'W')
        claims.push(
            [
                `Q.Claim Q.${x.profile} F.images Q.${x.build} ${x.globalVersion} Q.${x.environment} Q.${x.account}`,
                BigInt('0x' + x.address.slice(2)),
                x.balance,
                x.fuel,
                x.gasLimit,
                x.methodId,
                a + '.args',
                program + '.wire',
                store + '.wire',
                a + '.heap',
                a + '.s0',
                a + '.path0',
                a + '.s' + c.trace.events.length,
                a + '.expected'
            ].join(' ')
        )
        proofs.push(a + '.checked')
    }
    generated.GetterBatch =
        uses.join('\n') +
        '\n\npub checked : ' +
        product(claims, ' × ') +
        '\nchecked = ' +
        product(proofs, ', ') +
        '\n'
    return generated
}

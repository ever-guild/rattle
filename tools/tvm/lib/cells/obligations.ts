import { CheckFailure } from '../consumer.ts'
import { hash } from '../data.ts'
import { batchRoot, checkProduct } from './witness.ts'
import type { Candidate, Item } from './types.ts'
import type { Cell } from './boc.ts'

// The statement digests bind the public roots. Definition digests additionally
// bind the predicates, constructor fields, decoder and reduction rules they use.
const statements = {
    'TvmConsumer.Cells.deterministic': '6286c4cf42cba3ed0e0fb006cfb13db5a9510fca159dc34f1b4c6e9b828e81f5',
    'TvmConsumer.Cells.instantiate': '4ae31acfc719ddabafd3beb957a096f0837cb2b68d2769871c439a3a913a0883',
    'tvm.CellRun.compose': '9169974280e818223bb8511cdf90c12714e91a959ba8b79af80c609fc237d1e5',
    'tvm.CellStep.complete': '2fec525a8e2410f186163a67212faf140b480d2f5a0610b4be4bf05e23e1ec6c',
    'tvm.CellData.store-load': '1cf071f3cf0fb8d561b7b67bf9f2e2ede30cc3adedc70573129999bc109b4970',
    'tvm.CellLabels.long-label-boundary': '4feba8586360abb2612da138457fd86c7b5315ab0db1646392d74f7d9cb6c9b9',
    'tvm.CellLabels.update-lookup': 'b431f482948c8edc7dd2028201dfe33010023ccf756deab5511c557e3640e443',
    'tvm.CellLabels.fork-update-lookup': 'b3af1521bb1e7895e1dbc52eb4dfa6e0a28d3b9c2aebd7497331bce0630a355b',
    'tvm.CellLabels.keeps-left': 'c446c00f8b184f7767fa672dcac91e2d54edca925a46069025abafb9aace91e4',
    'tvm.CellLabels.keeps-right': '0e7fa590d5f6fa87ef92520ab3c9a01729664db4186b0983bae91e48661fadcd',
    'tvm.CellHeap.preserves': 'f29c56f627493a75fedcc80ae432fd8bff74e536be99c9b1d5afb781cdf1990b',
    'tvm.CellHeap.same-sound': '86f8712fafaeeb35ef9d8353f14920a01cce5661fcfacf19f02e56cc561060de',
    'tvm.CellData.ref-order': '98ed6800d92697c8800e428276a0e1ac105b18aaa2bc3fdacf993f64cd972c16',
    'tvm.CellRun.checked': 'a22c433ca915b869eb1f50dae858461490dadcde35af50a2903a32202612d838',
    'tvm.CellRun.endpoint': 'd8633da727777c053ebf2958c139401fd87845b0efc03a3416e6cac88663ecec',
    'tvm.CellStep.sound': 'd71efc5f25e224e0e94539affe908565047b94adab2678da46a5d6651f13114b',
    'tvm.CellState.saved-data': 'bc6169667bfac4f038af70189bb5864d119d8acc79918e5f7defe28ded2734da',
    'tvm.CellHeap.inserted': 'aa4b1699aefe12df81010303c461a1c57a8090448625d9521d59b60ad1ece0d2',
    'tvm.CellState.reload-price': 'b4a2a3e05a7d16b25a6fcdf98e554cfeab7a583ba7c893152f68cabdccffc880',
    'tvm.CellState.fresh-price': 'b5ca7fe35fd5f8661a392064d5c949d7bd5795fa21f26f8875b1e1d9544a0b2b',
    'tvm.CellControl.restores-handler': 'ee5556b6de4d8f9af13456c8dbbda35bcba7a1555beb216cf83809ff6da33be2'
}
const definitions = {
    'TvmConsumer.Cells': '94c334cfe316f400665dd59c27d0d1de3d98fd0510a95f135795717596d47df6',
    'tvm.CellBits': 'ccf8e3b6ce7e6ddbca5672133ef98deb11e29cd9e2dbb84162b0cf412edd629d',
    'tvm.CellControl': '4676598c697a18f3647ffbc4e9b0bd4e94ccb2f13e048569c565a02890945a62',
    'tvm.CellData': 'e9476dca492f4306bb0f5235c4d1505c2b463e922af955aca7097a5294856d7c',
    'tvm.CellDecode': '6ddfb55f7bc22242e0a79bd40541f2cebacacdf792538d58717c09a5a55a12be',
    'tvm.CellDictionary': 'ecb770a25fc489a7e9b6153bdeb0e5234c9747719e2a272629894a6e6d0c01d7',
    'tvm.CellExec': 'd119772cfc6ff3197fa1d270d378ff85e18f4dd457c705f556ed322661e0f412',
    'tvm.CellHeap': '9cb1e5817e7018acd9b2d42b9c8c6dc6d36914de761ba767ff0f47014ecd739e',
    'tvm.CellLabels': 'cb6125e28be4877b521c3ddce2bec3e24a83a3a8e13ea953864f796e64b4cf58',
    'tvm.CellRun': '557bd4c1808970cc067e3f06735c662a321bf2346f39d30b6e01a3ee8fca08ed',
    'tvm.CellState': '48c994b61ea9dda2be6521a403d2af5c166eb67c4526b30b72be0dc9ebd957c3',
    'tvm.CellStep': '3f805bdfcca44cafb14cc45071b020f333a63dcc904ac7b439ce7541e6d50c4e'
}

export const roots = [...Object.keys(statements), batchRoot]

const reject = (message: string): never => {
    throw new CheckFailure('core', 3, message)
}
const nat = (x: number | string | bigint) => '\\nat ' + x
const integer = (x: number | string) =>
    BigInt(x) < 0n
        ? '"native.Int.Defs.neg_succ" ' + nat(-BigInt(x) - 1n)
        : '"native.Int.Defs.of_nat" ' + nat(x)
const list = (xs: string[]) => [...xs.map((x) => '"std.List.Defs.◌∷◌" ' + x), '"std.List.Defs.[]"'].join(' ')
const row = (c: Cell) =>
    [
        '"tvm.CellHeap.row"',
        nat(c.bits.length),
        nat(BigInt('0b' + (c.bits || '0'))),
        list(c.refs.map(nat))
    ].join(' ')
const item = (v: Item) => {
    const prefix = '"tvm.CellState.'
    if ('int' in v) return prefix + 'number" ' + integer(v.int)
    if ('null' in v) return prefix + 'absent"'
    if ('cell' in v) return prefix + 'cell" ' + nat(v.cell)
    if ('tuple' in v) return prefix + 'tuple" ' + nat(v.tuple)
    if ('builder' in v) return prefix + 'builder" ' + row(v.builder)
    const p = 'slice' in v ? v.slice : v.cont
    return (
        prefix +
        ('slice' in v ? 'slice' : 'cont') +
        '" "tvm.CellHeap.at" ' +
        [p.cell, p.bit, p.ref].map(nat).join(' ')
    )
}

// Read back the core's constructor terms, independently of the AnTT emitter.
// Parentheses group applications of fixed-arity constructors and lists.
function literals(i: number, c: Candidate, values: Map<string, string>) {
    const same = (name: string, value: string) => {
        const id = 'TvmConsumer.CellCase' + i + '.' + name
        if (values.get(id)?.replace(/[()]/g, '') !== value) reject('Wrong core literal ' + id)
    }
    const { input, outcome: o } = c
    same('bytes', list([...Buffer.from(input.codeBocHex, 'hex')].map(nat)))
    same('args', list(input.stack.toReversed().map(item)))
    if (o.kind !== 'halt') return same('expected', '"std.Option.none"')
    const p = o.committedState
    const saved = p
        ? '"std.Option.some" record {0 = ' + nat(p.c4) + '; 1 = ' + nat(p.c5) + '}'
        : '"std.Option.none"'
    same(
        'expected',
        '"std.Option.some" record {raw = ' +
            integer(o.vmRaw) +
            '; visible = ' +
            integer(o.exitCode) +
            '; consumed = ' +
            nat(o.gasConsumed) +
            '; remaining = ' +
            integer(o.gasRemaining) +
            '; stack = ' +
            list(o.stack.toReversed().map(item)) +
            '; cells = ' +
            list(o.cells.map(row)) +
            '; tuples = ' +
            list(o.tuples.map((t) => list(t.map(item)))) +
            '; live4 = ' +
            nat(o.liveC4) +
            '; live5 = ' +
            nat(o.liveC5) +
            '; committed = ' +
            saved +
            '; commits = ' +
            nat(o.commits) +
            '}'
    )
}

export function inspect(types: Map<string, string>, output: string, cases: Candidate[]) {
    for (const [name, expected] of Object.entries(statements))
        if (hash(types.get(name) ?? '') !== expected) reject('Wrong theorem type for ' + name)
    checkProduct(types.get(batchRoot) ?? '', cases)
    const lines = output.split('\n'),
        groups = new Map<string, Map<string, string>>(),
        values = new Map<string, string>()
    for (let i = 0; i < lines.length; i++) {
        let decl = lines[i]
        const data = /^"(TvmConsumer\.CellCase\d+\.(?:bytes|args|expected))" = (.+)$/.exec(decl)
        if (data) {
            if (values.has(data[1]) && values.get(data[1]) !== data[2])
                reject('Conflicting literal ' + data[1])
            values.set(data[1], data[2])
        }
        const m = /^(data |record )?"(tvm\.Cell[A-Za-z]+|TvmConsumer\.Cells)\.([^"]+)" /.exec(decl)
        if (!m) continue
        const [, kind, module, name] = m
        if (kind) {
            while (lines[i + 1]?.startsWith('  ')) decl += '\n' + lines[++i]
        } else if (!decl.startsWith('= ', m[0].length)) continue
        const group = groups.get(module) ?? new Map<string, string>()
        if (group.has(name) && group.get(name) !== decl)
            reject('Conflicting definition ' + module + '.' + name)
        group.set(name, decl)
        groups.set(module, group)
    }
    for (const [module, pin] of Object.entries(definitions)) {
        const group = groups.get(module)
        if (!group || hash([...group.values()].sort().join('\n') + '\n') !== pin)
            reject('Changed cell semantics in ' + module)
    }
    for (const [i, c] of cases.entries()) literals(i, c, values)
}

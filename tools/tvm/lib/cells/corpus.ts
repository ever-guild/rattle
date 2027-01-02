import { encodeBoc, type Cell } from './boc.ts'
import { profile, type Request } from './types.ts'

const raw = (bits = '', refs: number[] = []): Cell => ({ bits, refs })
const code = (hex: string, refs: number[] = []) => {
    if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new Error('Invalid bytecode')
    return raw([...Buffer.from(hex, 'hex')].map((x) => x.toString(2).padStart(8, '0')).join(''), refs)
}

export function corpus(): Request[] {
    const cases: Request[] = []
    function add(name: string, rows: Cell[], gas = 1000000, stack: (bigint | null)[] = []) {
        cases.push({
            schema: 'tvm.cells-request.v1',
            case: name,
            profile,
            globalVersion: 19,
            environment: 'oracle60-v1',
            codeBocHex: encodeBoc(rows),
            stack: stack.map((x) => (x === null ? { null: true } : { int: String(x) })),
            gasLimit: String(gas),
            fuel: 128
        })
    }

    // Descriptors on both sides of an octet, partial cursors, and ordered refs
    const a = raw('1'),
        b = raw('0010101'),
        c = raw('100001010'),
        full = raw('10'.repeat(511) + '1')
    add('empty', [code('')])
    for (const data of [raw(), a, b, code('a5'), c, full]) {
        const n = data.bits.length
        add('copy-' + n, [code('89c8cec9d0d74b', [1]), data])
        if (n > 0 && n <= 256)
            add('read-' + n, [code('89d3' + (n - 1).toString(16).padStart(2, '0') + 'd1', [1]), data])
    }
    add('load-256', [code('89d3ffd1', [1]), raw('1'.repeat(256))])
    add('partial-slice', [code('89d302d4', [1]), raw(c.bits, [2, 3]), a, b])
    add('two-byte-offset', [code('8888', [1, 2]), full, raw('0'.repeat(1023))])
    for (let n = 1; n <= 4; n++) {
        const children = [a, b, c, raw()].slice(0, n)
        add('refs-' + n, [
            code('89' + 'd4'.repeat(n) + 'd1', [1]),
            raw(
                '',
                children.map((_, i) => 2 + i)
            ),
            ...children
        ])
    }
    add('equal-rows', [code('8989', [1, 2]), a, a])
    add('alias-load', [code('8820d030d0d74b', [1]), c])
    add('ordered-build', [code('8888c8ccccc9', [1, 2]), a, b])
    add('nested-build', [code('8875c8cb02ccc9d0d302d4d1', [1]), a])
    add('builder', [code('71c8cb00')])
    add('wide-build', [code('c8cbffc9')], 1000000, [(1n << 256n) - 1n])
    add('overflow-bits', [code('7189c8cecb00', [1]), full])
    add('overflow-refs', [code('8889c8cecc', [1, 2]), a, raw('', [3, 3, 3, 3]), b])
    add('missing-bit', [code('89d301', [1]), a])
    add('missing-ref', [code('89d4', [1]), a])
    add('remaining-bits', [code('89d1', [1]), a])
    add('remaining-refs', [code('89d1', [1]), raw('', [2]), a])
    add('unsigned-range', [code('7fc8cb00')])
    add('short-store', [code('71cc')])
    add('wrong-type', [code('6dd0')])
    // Prices at the exact boundary, a repeated load, and each depletion stage
    for (const gas of [17, 117, 118, 160, 161, 165, 166])
        add('load-gas-' + gas, [code('8989', [1, 1]), b], gas)
    for (const gas of [535, 536, 541]) add('create-gas-' + gas, [code('c8c9')], gas)
    add('transfer-gas', [code('f207')], 75)
    // Code and data use different reference cursors
    add('jump-chain', [code('71', [1]), code('72', [2]), code('73')])
    add('jump-after-data', [code('88', [1, 2]), a, code('d0d74b')])
    add('nested-calls', [code('8ad872', [1]), code('8ad8db30', [2]), code('71')])
    add('call-args', [code('74718ada11', [1]), code('72')])
    add('call-no-results', [code('74718ada10', [1]), code('72')])
    add('short-call', [code('8ada11', [1]), code('72')])
    add('short-return', [code('8ada01', [1]), code('')])
    add('alternate-exit', [code('8ad871', [1]), code('db31')])
    add('restore-registers', [
        code('88ed548ad8ed44ed45', [1, 2]),
        a,
        code('eda4eda588ed5488ed55', [3, 4]),
        b,
        c
    ])
    add('commit-then-fail', [code('88ed5488ed55f80f88ed54f207', [1, 2, 3]), a, b, c])
    add('discard-live', [code('88ed54f207', [1]), a])
    add('auto-commit', [code('f80f88ed55', [1]), a])
    add('throw-zero', [code('f200')])
    add('throw-one', [code('f201')])
    add('catch', [code('8a8af2ff71', [1, 2]), code('f23f'), code('01')])
    add('try-return', [code('8a8af2ff72', [1, 2]), code('71'), code('73')])
    add('rethrow', [
        code('8a8af2ff', [1, 2]),
        code('8a8af2ff', [3, 4]),
        code('74'),
        code('f207'),
        code('f209')
    ])
    add('tuples', [code('80806d886f036f016f216f23', [1]), a])
    add('nested-tuple', [code('6f007f6d6f036f01')])
    add('index-last', [code('71726f026f11')])
    add('index-past', [code('716f016f11')])
    add('wrong-arity', [code('6f006f21')])
    add('null-input', [code('6f02')], 1000000, [-9n, null])

    const single = '88716d71f417'
    const both = '8871' + '88706d71f417' + '71f417'
    add('dict-empty', [code('716d71f40f')])
    add('dict-put-get', [code(single + '710171f40f', [1]), a])
    add('dict-miss', [code(single + '700171f40f', [1]), a])
    add('dict-hit-again', [code('8871' + single + '71f417', [1, 2]), b, a])
    add('dict-split', [code(both, [1, 2]), b, a])
    add('dict-min', [code(both + '71f487', [1, 2]), b, a])
    add('dict-max', [code(both + '71f48f', [1, 2]), b, a])
    add('dict-replace', [code('8871' + both + '71f417710171f40f', [1, 2, 3]), c, b, a])
    add('dict-key-range', [code('88726d71f417', [1]), a])
    add('dict-bad-leaf', [code('718871f40f', [1]), raw('0101')])
    for (const key of [0n, 42n, (1n << 256n) - 1n]) {
        const n = key === 0n ? 'zero' : key === 42n ? 'forty-two' : 'last'
        const width = '89d308d1'
        add(
            'dict-256-' + n,
            [code('88016d' + width + 'f417' + width + 'f40f', [1, 2, 2]), b, raw('100000000')],
            1000000,
            [key, key]
        )
    }
    add('dict-reverse-split', [code('8870' + single + '71f417', [1, 2]), b, a])
    add('dict-bad-get', [code('7f6d71f40f')])
    add('dict-min-empty', [code('6d71f487')])
    add('dict-max-empty', [code('6d71f48f')])
    add('dict-fork-create-short', [code(both, [1, 2]), b, a], 2000)
    add('same-child-twice', [code('89d4d4d1', [1]), raw('', [2, 2]), a])
    add('tuple-max', [code('71'.repeat(15) + '6f0f6f1e')])
    add('tuple-gas-short', [code('71726f02')], 63)
    add('catch-underflow', [code('8a8af2ff', [1, 2]), code('30'), code('01')])
    add('exit-with-saved-stack', [code('718ada00', [1]), code('db31')])
    return cases
}

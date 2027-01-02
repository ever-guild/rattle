import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decode, ids, type CodeCell } from '../lib/cells/decode.ts'

const bits = (hex: string) =>
    [...Buffer.from(hex, 'hex')].map((byte) => byte.toString(2).padStart(8, '0')).join('')
const cell = (hex: string, refs: number[] = []): CodeCell => ({ bits: bits(hex), refs })
const right = (fn: () => unknown, code: string, reason?: string) =>
    assert.throws(
        fn,
        (error: unknown) =>
            !!error &&
            typeof error === 'object' &&
            'code' in error &&
            error.code === code &&
            (!reason || ('message' in error && String(error.message).includes(reason)))
    )

test('declares the requested closed opcode catalogue in order', () => {
    assert.deepEqual(ids, [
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
    ])
})

test('decodes all admitted fixed opcodes at exact widths and base gas', () => {
    const cases: [string, string, number][] = [
        ['DUP', '20', 8],
        ['SWAP', '01', 8],
        ['DROP', '30', 8],
        ['PUSHNULL', '6d', 8],
        ['CTOS', 'd0', 8],
        ['LDREF', 'd4', 8],
        ['ENDS', 'd1', 8],
        ['NEWC', 'c8', 8],
        ['STREF', 'cc', 8],
        ['STSLICE', 'ce', 8],
        ['ENDC', 'c9', 8],
        ['SBITREFS', 'd74b', 16],
        ['EXECUTE', 'd8', 8],
        ['RET', 'db30', 16],
        ['RETALT', 'db31', 16],
        ['COMMIT', 'f80f', 16],
        ['TRY', 'f2ff', 16],
        ['DICTUGETREF', 'f40f', 16],
        ['DICTUSETREF', 'f417', 16],
        ['DICTUMINREF', 'f487', 16],
        ['DICTUMAXREF', 'f48f', 16]
    ]
    for (const [id, hex, width] of cases) {
        const decoded = decode(cell(hex), 0, 0)
        assert.equal(decoded.id, id)
        assert.equal(decoded.bits, bits(hex))
        assert.deepEqual(decoded.args, [])
        assert.deepEqual(decoded.refs, [])
        assert.equal(decoded.charge, 10 + width)
    }
})

test('decodes signed immediates and width operands at their boundaries', () => {
    for (let nibble = 0; nibble < 16; nibble++) {
        const decoded = decode(cell('7' + nibble.toString(16)), 0, 0)
        assert.equal(decoded.id, 'PUSHINT_4')
        assert.deepEqual(decoded.args, [((nibble + 5) & 15) - 5])
        assert.equal(decoded.charge, 18)
    }
    for (const [hex, expected] of [
        ['807f', 127],
        ['8080', -128],
        ['80ff', -1],
        ['8000', 0]
    ] as const) {
        const decoded = decode(cell(hex), 0, 0)
        assert.equal(decoded.id, 'PUSHINT_8')
        assert.deepEqual(decoded.args, [expected])
        assert.equal(decoded.charge, 26)
    }
    for (const [hex, id] of [
        ['cb00', 'STU'],
        ['cbff', 'STU'],
        ['d300', 'LDU'],
        ['d3ff', 'LDU']
    ] as const) {
        const decoded = decode(cell(hex), 0, 0)
        assert.equal(decoded.id, id)
        assert.deepEqual(decoded.args, [hex.endsWith('00') ? 1 : 256])
        assert.equal(decoded.charge, 26)
    }
    assert.deepEqual(decode(cell('da0f'), 0, 0).args, [0, 15])
    assert.deepEqual(decode(cell('daf0'), 0, 0).args, [15, 0])
    assert.deepEqual(decode(cell('f23f'), 0, 0).args, [63])
    assert.deepEqual(decode(cell('6f0f'), 0, 0).args, [15])
    assert.deepEqual(decode(cell('6f1a'), 0, 0).args, [10])
    assert.deepEqual(decode(cell('6f2b'), 0, 0).args, [11])
})

test('restricts control register forms to c4 and c5', () => {
    for (const [hex, id, register] of [
        ['ed44', 'PUSHCTR', 4],
        ['ed45', 'PUSHCTR', 5],
        ['ed54', 'POPCTR', 4],
        ['ed55', 'POPCTR', 5],
        ['eda4', 'SAVECTR', 4],
        ['eda5', 'SAVECTR', 5]
    ] as const) {
        const decoded = decode(cell(hex), 0, 0)
        assert.equal(decoded.id, id)
        assert.deepEqual(decoded.args, [register])
        assert.equal(decoded.bits.length, 16)
        assert.equal(decoded.charge, 26)
    }
    for (const hex of ['ed40', 'ed46', 'ed50', 'eda6'])
        right(() => decode(cell(hex), 0, 0), 'UNSUPPORTED_PROFILE', 'only admits c4 and c5')
})

test('consumes code refs in order and preserves duplicate aliases', () => {
    const code = cell('88898a', [9, 9, 4])
    const a = decode(code, 0, 0),
        b = decode(code, 8, 1),
        c = decode(code, 16, 2)
    assert.deepEqual([a.id, b.id, c.id], ['PUSHREF', 'PUSHREFSLICE', 'PUSHREFCONT'])
    assert.deepEqual([a.refs, b.refs, c.refs], [[9], [9], [4]])
    assert.deepEqual([a.bits.length, b.bits.length, c.bits.length], [8, 8, 8])
    assert.deepEqual([a.charge, b.charge, c.charge], [18, 18, 18])
    assert.deepEqual(decode({ bits: '', refs: [7, 7] }, 0, 1), {
        id: 'implicit-jmpref',
        bits: '',
        args: [],
        refs: [7],
        charge: 10
    })
    assert.deepEqual(decode({ bits: '', refs: [] }, 0, 0), {
        id: 'implicit-ret',
        bits: '',
        args: [],
        refs: [],
        charge: 5
    })
})

test('decodes from non-byte-aligned cursors without losing exact consumed bits', () => {
    const code = { bits: '101' + bits('807f') + '001', refs: [] }
    const decoded = decode(code, 3, 0)
    assert.equal(decoded.id, 'PUSHINT_8')
    assert.equal(decoded.bits, bits('807f'))
    assert.deepEqual(decoded.args, [127])
    assert.equal(decoded.charge, 26)
})

test('rejects short fields, missing code refs, explicit JMPREF, unsupported opcodes and cursors', () => {
    for (const hex of ['80', 'cb', 'd3', 'da', 'db32', 'f2', '6f', 'ed'])
        right(() => decode(cell(hex), 0, 0), 'UNSUPPORTED_PROFILE')
    for (const hex of ['88', '89', '8a'])
        right(() => decode(cell(hex), 0, 0), 'UNSUPPORTED_PROFILE', 'missing its code reference')
    right(() => decode(cell('db3d', [1]), 0, 0), 'UNSUPPORTED_PROFILE')
    right(() => decode(cell('00'), 0, 0), 'UNSUPPORTED_PROFILE', 'unsupported opcode')
    right(() => decode(cell('d8'), -1, 0), 'INVALID_REQUEST', 'bit cursor')
    right(() => decode(cell('d8'), 0, 1), 'INVALID_REQUEST', 'ref cursor')
})

import assert from 'node:assert/strict'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const schemaDir = join(import.meta.dirname, '../../../tvm-model/schemas')
const fixtures = join(import.meta.dirname, '../../../tvm-model/fixtures/cp0-getter-v1')
const names = ['getter-types', 'getter-request', 'getter-trace', 'getter-observation', 'getter-stop'] as const
const ajv = new Ajv2020({ strict: true, allErrors: true })
const typeSchema = JSON.parse(readFileSync(join(schemaDir, 'getter-types.schema.json'), 'utf8'))
ajv.addSchema(typeSchema, 'getter-types.schema.json')
const validators = Object.fromEntries(
    names.map((name) => [
        name,
        ajv.compile(JSON.parse(readFileSync(join(schemaDir, name + '.schema.json'), 'utf8')))
    ])
)
const userCode = readFileSync(join(fixtures, 'func-user.boc')).toString('hex')
const userData = readFileSync(join(fixtures, 'func-master.boc')).toString('hex')
const address = '0:' + 'a'.repeat(64)
const cases = {
    supplier: { account: 'supplier', method: 'get_asset_principal', methodId: 79099, args: ['42'] },
    borrower: { account: 'borrower', method: 'get_asset_principal', methodId: 79099, args: ['42'] },
    missing: { account: 'supplier', method: 'get_asset_principal', methodId: 79099, args: ['43'] },
    'supply-round': {
        account: 'supplier',
        method: 'getAccountAssetBalance',
        methodId: 85756,
        args: ['42', '1250000000000', '1000000000000']
    },
    'borrow-round': {
        account: 'borrower',
        method: 'getAccountAssetBalance',
        methodId: 85756,
        args: ['42', '1000000000000', '1500000000000']
    },
    totals: { account: 'master', method: 'get_asset_total_principals', methodId: 71695, args: ['42'] }
} as const
function request(build: 'func' | 'tolk', name: keyof typeof cases) {
    return {
        schema: 'tvm.getter-request.v1',
        case: `${build}-${name}`,
        profile: 'cp0-getter-v1',
        build,
        ...cases[name],
        globalVersion: 19,
        environment: 'evaa-getters-v1',
        gasLimit: '1000000',
        fuel: 128,
        codeBocHex: userCode,
        dataBocHex: userData,
        address,
        balance: '9999999979399'
    }
}
const cursor = { cell: 0, bit: 0, end: 1023, ref: 0, refEnd: 4 }
const state = { pc: cursor, stack: [{ int: '42' }], returns: [], loaded: [], paid: 0 }
const trace = {
    schema: 'tvm.getter-trace.v1',
    requestSha256: 'a'.repeat(64),
    states: [state],
    events: []
}
const observation = {
    schema: 'tvm.getter-observation.v1',
    kind: 'halt',
    exitCode: 0,
    vmRaw: -1,
    gasConsumed: '4126',
    gasRemaining: '995874',
    stack: ['254', '1'],
    committed: true,
    c4: 'data',
    c5: 'empty'
}
const stop = {
    schema: 'tvm.getter-stop.v1',
    kind: 'unsupported',
    reason: 'Unsupported opcode',
    steps: 0,
    pc: cursor
}

test('closed getter schemas compile in strict Ajv 2020 mode and accept all 12 request cases', () => {
    assert.equal(validators['getter-types'](cursor), true)
    const encodingGroups = typeSchema.$defs.decoded.allOf[1].oneOf
    assert.equal(encodingGroups.length, 44)
    assert.equal(
        encodingGroups.reduce(
            (count: number, row: { oneOf?: unknown[] }) => count + (row.oneOf?.length ?? 1),
            0
        ),
        61
    )
    assert.equal(validators['getter-types']({ cell: 0, bit: 1024, end: 1024, ref: 0, refEnd: 0 }), false)
    for (const build of ['func', 'tolk'] as const)
        for (const name of Object.keys(cases) as (keyof typeof cases)[])
            assert.equal(
                validators['getter-request'](request(build, name)),
                true,
                JSON.stringify(validators['getter-request'].errors)
            )
    assert.equal(validators['getter-trace'](trace), true)
    assert.equal(validators['getter-observation'](observation), true)
    assert.equal(validators['getter-stop'](stop), true)
})

test('getter requests reject mismatched case metadata, malformed wire strings and extra fields', () => {
    const valid = request('func', 'supply-round')
    for (const changed of [
        { ...valid, extra: true },
        { ...valid, account: 'borrower' },
        { ...valid, methodId: 123 },
        { ...valid, case: 'func-unknown' },
        { ...valid, address: '1:' + 'a'.repeat(64) },
        { ...valid, codeBocHex: 'AA' },
        { ...valid, dataBocHex: '0' },
        { ...valid, fuel: 129 },
        { ...valid, balance: '-1' }
    ])
        assert.equal(validators['getter-request'](changed), false)
    assert.equal(validators['getter-request']({ ...valid, fuel: 1 }), true)
})

test('getter traces enforce stack, call, load, path, cursor and event bounds', () => {
    const maxState = {
        ...state,
        pc: { cell: 1023, bit: 1023, end: 1023, ref: 4, refEnd: 4 },
        stack: Array.from({ length: 32 }, (_, i) => ({ int: String(i) })),
        returns: Array.from({ length: 16 }, () => cursor),
        loaded: Array.from({ length: 64 }, (_, i) => i),
        paid: 1000000
    }
    const decoded = { id: 'PUSHCONT', hex: '8e12' + '00'.repeat(18), costBits: 16, span: 160, arg: 18 }
    const lookup = {
        root: 1023,
        key: '42',
        width: 256,
        path: Array.from({ length: 65 }, (_, i) => i),
        leaf: cursor
    }
    const maxTrace = {
        ...trace,
        states: Array.from({ length: 129 }, () => maxState),
        events: Array.from({ length: 128 }, (_, index) => ({
            index,
            instruction: decoded,
            lookup,
            charge: 1000000
        }))
    }
    assert.equal(
        validators['getter-trace'](maxTrace),
        true,
        JSON.stringify(validators['getter-trace'].errors)
    )
    for (const badInstruction of [
        { ...decoded, hex: 'a8' },
        { ...decoded, costBits: 8 },
        { ...decoded, id: 'MUL' }
    ]) {
        const badTrace = {
            ...trace,
            events: [{ index: 0, instruction: badInstruction, lookup: null, charge: 26 }]
        }
        assert.equal(validators['getter-trace'](badTrace), false)
    }
    assert.equal(validators['getter-trace']({ ...trace, states: Array(130).fill(state) }), false)
    assert.equal(
        validators['getter-trace']({
            ...trace,
            events: Array(129).fill({ index: 0, instruction: 'halt', lookup: null, charge: 0 })
        }),
        false
    )
    assert.equal(
        validators['getter-trace']({ ...trace, states: [{ ...state, returns: Array(17).fill(cursor) }] }),
        false
    )
    assert.equal(
        validators['getter-trace']({
            ...trace,
            states: [{ ...state, stack: Array(33).fill({ null: true }) }]
        }),
        false
    )
    assert.equal(
        validators['getter-trace']({ ...trace, states: [{ ...state, loaded: Array(65).fill(0) }] }),
        false
    )
    assert.equal(validators['getter-trace']({ ...trace, extra: 1 }), false)
})

test('getter terminal records enforce their closed scalar and stack shapes', () => {
    for (const invalid of [
        { ...observation, exitCode: 1 },
        { ...observation, committed: false },
        { ...observation, gasConsumed: '1000001' },
        { ...observation, stack: Array(33).fill('0') },
        { ...observation, extra: true }
    ])
        assert.equal(validators['getter-observation'](invalid), false)
    for (const invalid of [
        { ...stop, kind: 'halt' },
        { ...stop, steps: 129 },
        { ...stop, extra: true }
    ])
        assert.equal(validators['getter-stop'](invalid), false)
})

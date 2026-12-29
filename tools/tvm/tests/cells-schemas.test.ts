import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Ajv2020 } from 'ajv/dist/2020.js'

const root = new URL('../../../', import.meta.url).pathname
const schema = (name: string) =>
    JSON.parse(readFileSync(join(root, 'tvm-model/schemas/cells-' + name + '.schema.json'), 'utf8'))
const ajv = new Ajv2020({ strict: true })
ajv.addSchema(schema('types'), 'cells-types.schema.json')
const validate = (name: string) => ajv.compile(schema(name))
const cell = { bits: '', refs: [] }
const cursor = { cell: 0, bit: 0, ref: 0 }
const state = {
    cc: { code: cursor },
    stack: [{ int: '0' }],
    c0: null,
    c2: null,
    c4: 0,
    c5: 0,
    loaded: [],
    commits: 0,
    committedState: null,
    paid: '0',
    cellCount: 1,
    frameCount: 0,
    tupleCount: 0
}

test('cells wire schemas accept hand-built valid payloads and reject invalid variants', () => {
    const request = {
        schema: 'tvm.cells-request.v1',
        case: 'schema-check',
        profile: 'cp0-cells-v1',
        globalVersion: 19,
        environment: 'oracle60-v1',
        codeBocHex: 'b5ee9c72010101010002000000',
        stack: [{ null: true }],
        gasLimit: '0',
        fuel: 1
    }
    const trace = {
        schema: 'tvm.cells-trace.v1',
        requestSha256: 'a'.repeat(64),
        cells: [cell],
        frames: [],
        tuples: [],
        states: [state],
        events: [
            {
                index: 0,
                before: 0,
                after: 0,
                instruction: { id: 'implicit-ret', bits: '', args: [], refs: [], charge: 5 },
                gasBefore: '1',
                gasAfter: '-4',
                charge: '5',
                exception: null,
                kind: 'implicit-ret'
            }
        ]
    }
    const observation = {
        schema: 'tvm.cells-observation.v1',
        kind: 'halt',
        vmRaw: -1,
        exitCode: 0,
        gasConsumed: '5',
        gasRemaining: '-4',
        stack: [{ cell: 0 }, { slice: cursor }, { builder: cell }, { tuple: 0 }, { cont: cursor }],
        cells: [cell],
        tuples: [[]],
        liveC4: 0,
        liveC5: 0,
        committed: false,
        committedState: null,
        commits: 0
    }
    const lean = {
        steps: 1,
        observation: {
            schema: 'tvm.cells-lean.v1',
            kind: 'halt',
            vmRaw: -1,
            exitCode: 0,
            gasConsumed: '5',
            gasRemaining: '-4',
            stack: [
                { cell: 'b5ee9c72010101010002000000' },
                { slice: 'b5ee9c72010101010002000000' },
                { builder: 'b5ee9c72010101010002000000' },
                { tuple: [{ int: '42' }, { null: true }] }
            ],
            committed: false,
            liveC4: 'b5ee9c72010101010002000000',
            liveC5: 'b5ee9c72010101010002000000',
            committedState: null
        }
    }
    const stop = {
        schema: 'tvm.cells-stop.v1',
        kind: 'unsupported',
        stage: 'decode',
        reason: 'outside profile',
        control: { code: cursor },
        steps: 0
    }

    for (const [name, value] of Object.entries({ request, trace, observation, lean, stop }))
        assert.equal(validate(name)(value), true, name)
    for (const [name, value] of Object.entries({ request, trace, observation, lean, stop })) {
        const invalid = structuredClone(value) as Record<string, unknown>
        invalid.unexpected = true
        assert.equal(validate(name)(invalid), false, name + ' rejects unknown fields')
    }
    assert.equal(validate('lean')({ steps: 1, kind: 'cutoff' }), true)
    assert.equal(validate('request')({ ...request, codeBocHex: 'GG' }), false)
    assert.equal(validate('request')({ ...request, stack: [{ int: '01' }] }), false)
    assert.equal(validate('trace')({ ...trace, cells: [{ bits: '2', refs: [] }] }), false)
    assert.equal(validate('trace')({ ...trace, cells: [{ bits: '', refs: [2048] }] }), false)
    assert.equal(
        validate('trace')({
            ...trace,
            events: [
                {
                    ...trace.events[0],
                    instruction: { id: 'NOT_AN_OP', bits: '', args: [], refs: [], charge: 5 }
                }
            ]
        }),
        false
    )
    assert.equal(validate('observation')({ ...observation, committed: true, committedState: null }), false)
    assert.equal(
        validate('lean')({
            ...lean,
            observation: { ...lean.observation, stack: [{ cont: 'b5ee9c72010101010002000000' }] }
        }),
        false
    )
    assert.equal(validate('stop')({ ...stop, stage: 'unknown' }), false)
})

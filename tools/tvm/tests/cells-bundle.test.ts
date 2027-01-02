import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { replay } from '../lib/bundle.ts'
import { saveCells } from '../lib/cells/bundle.ts'
import { cellInfo, encodeBoc, type Cell } from '../lib/cells/boc.ts'
import { model, read } from '../lib/data.ts'
import { publish } from '../lib/files.ts'
import type { Request, Trace } from '../lib/cells/types.ts'

type Index = { schema: string; files: { path: string; bytes: number; sha256: string }[] }
type Fixture = { input: Request }
const programs = read<Request[]>(join(model, 'fixtures/cp0-cells-v1/programs.json'))
const differences = read<Fixture[]>(join(model, 'fixtures/cp0-cells-v1/differences.json'))
const program = (name: string) => {
    const request = programs.find((row) => row.case === name)
    assert(request, `missing ${name} fixture`)
    return request
}
function scratch(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm cells bundles '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}
function save(parent: string, input: Request) {
    return saveCells(parent, 'run', Buffer.from(JSON.stringify(input)))
}
function replayRun(bundle: string, pin: string) {
    const result = replay(bundle, pin)
    assert('replayed' in result)
    assert('terminal' in result)
    return result
}
function filesFrom(bundle: string) {
    const index = JSON.parse(readFileSync(join(bundle, 'index.json'), 'utf8')) as Index
    const files = Object.fromEntries(
        index.files.map(({ path }) => [path, JSON.parse(readFileSync(join(bundle, path), 'utf8'))])
    )
    return { index, files }
}
function republish(parent: string, bundle: string, change: (files: Record<string, unknown>) => void) {
    const { index, files } = filesFrom(bundle)
    change(files)
    return publish(parent, index.schema, files)
}
const incomplete = (error: unknown) =>
    !!error && typeof error === 'object' && 'code' in error && error.code === 'INCOMPLETE_EVIDENCE'

test('direct save and offline replay preserve an ordinary run and raw ordered refs', (t) => {
    const dir = scratch(t)
    const saved = save(dir, program('ordered-build'))
    assert.equal(saved.status, 0)
    assert.equal(saved.terminal, 'halt')
    const result = replayRun(saved.bundle, saved.indexSha256)
    assert.equal(result.replayed, true)
    assert.equal(result.status, 0)
    assert.equal(result.comparison, 'not-run')

    const observation = JSON.parse(readFileSync(join(saved.bundle, 'observation.json'), 'utf8')) as {
        cells: Cell[]
        stack: { cell: number }[]
    }
    const built = observation.cells[observation.stack[0]!.cell]!
    assert.deepEqual(built.refs, [1, 2])
    const originalHash = cellInfo(observation.cells)[observation.stack[0]!.cell]!.hash
    const reordered = structuredClone(observation.cells)
    reordered[observation.stack[0]!.cell]!.refs.reverse()
    const reorderedHash = cellInfo(reordered)[observation.stack[0]!.cell]!.hash
    assert.notEqual(originalHash, reorderedHash)
})

test('saved fuel cutoff replays offline and unsupported fixture remains a typed stop', (t) => {
    const dir = scratch(t)
    const cutoff = save(dir, { ...program('empty'), fuel: 1 })
    assert.equal(cutoff.terminal, 'cutoff')
    assert.equal(cutoff.status, 5)
    const cutoffReplay = replayRun(cutoff.bundle, cutoff.indexSha256)
    assert.equal(cutoffReplay.replayed, true)
    assert.equal(cutoffReplay.terminal, 'cutoff')

    const unsupportedInput = differences[0]!.input
    const unsupported = save(dir, unsupportedInput)
    assert.equal(unsupportedInput.case, 'save-registers')
    assert.equal(unsupported.terminal, 'unsupported')
    assert.equal(unsupported.status, 2)
    assert('stop' in unsupported)
    assert.match(unsupported.stop.reason, /Repeated SAVECTR/)
    const unsupportedReplay = replayRun(unsupported.bundle, unsupported.indexSha256)
    assert.equal(unsupportedReplay.replayed, true)
    assert.equal(unsupportedReplay.terminal, 'unsupported')
})

test('unexecuted bad code and unobservable final values stop and replay without a proof', (t) => {
    const dir = scratch(t)
    for (const [stage, rows, reason] of [
        ['closure', [{ bits: '110110110011000011111111', refs: [] }], /cell 0 bit 16 ref 0/], // RET then unknown opcode
        [
            'projection',
            [
                { bits: '10001010', refs: [1] },
                { bits: '', refs: [] }
            ],
            /Final continuations/
        ] // PUSHREFCONT
    ] as const) {
        const codeBocHex = encodeBoc(rows.map(({ bits, refs }) => ({ bits, refs: [...refs] })))
        const saved = save(dir, { ...program('empty'), codeBocHex })
        assert('stop' in saved)
        assert.equal(saved.stop.stage, stage)
        assert.match(saved.stop.reason, reason)
        assert.equal(saved.status, 2)
        assert.equal(saved.proof, 'not-run')
        assert.equal(replayRun(saved.bundle, saved.indexSha256).terminal, 'unsupported')
        const forged = republish(dir, saved.bundle, (files) => {
            files['stop.json'] = { ...saved.stop, stage: 'decode' }
        })
        assert.throws(() => replay(forged.bundle, forged.indexSha256), incomplete)
    }
})

test('a rebuilt transport index cannot hide altered loaded IDs, saved stack or register frame', (t) => {
    const dir = scratch(t)
    const cases: { name: string; edit: (trace: Trace) => void }[] = [
        {
            name: 'alias-load',
            edit: (trace) => {
                const loaded = trace.states.find((state) => state.loaded.length > 0)!.loaded
                loaded[0] = 0
            }
        },
        {
            name: 'call-args',
            edit: (trace) => {
                assert.deepEqual(trace.frames[0]!.saved, [{ int: '4' }])
                trace.frames[0]!.saved[0] = { int: '5' }
            }
        },
        {
            name: 'restore-registers',
            edit: (trace) => {
                assert.equal(trace.frames[1]!.c4, 4)
                trace.frames[1]!.c4 = 0
            }
        }
    ]
    for (const { name, edit } of cases) {
        const original = save(dir, program(name))
        const forged = republish(dir, original.bundle, (files) => edit(files['trace.json'] as Trace))
        assert.throws(() => replayRun(forged.bundle, forged.indexSha256), incomplete, name)
    }
})

test('replay rejects stale index pins and cross-profile request substitutions', (t) => {
    const dir = scratch(t)
    const saved = save(dir, program('empty'))
    assert.throws(() => replayRun(saved.bundle, '0'.repeat(64)), incomplete)

    const forged = republish(dir, saved.bundle, (files) => {
        const input = files['request.json'] as Record<string, unknown>
        input.profile = 'cp0-arith-v1'
    })
    assert.throws(() => replayRun(forged.bundle, forged.indexSha256), incomplete)
})

const code = (hex: string, refs: number[] = []): Cell => ({
    bits: [...Buffer.from(hex, 'hex')].map((b) => b.toString(2).padStart(8, '0')).join(''),
    refs
})

test('replays 201 full builders under the bundle limit and detects a reindexed prefix edit', (t) => {
    const dir = scratch(t)
    const codeBocHex = encodeBoc([
        code('89c8ce' + '20'.repeat(100), [1, 2]),
        { bits: '1'.repeat(1023), refs: [] },
        code('20'.repeat(100))
    ])
    const saved = save(dir, { ...program('empty'), codeBocHex, gasLimit: '1000000', fuel: 256 })
    assert.equal(saved.status, 0)
    assert('observation' in saved)
    assert.equal(saved.observation.stack.length, 201)
    const { index, files } = filesFrom(saved.bundle)
    const record = files['trace.json']
    assert.equal(record.schema, 'tvm.cells-trace-delta.v1')
    assert(index.files.find((f) => f.path === 'trace.json')!.bytes < 1 << 20)
    let stack: unknown[] = []
    for (const [i, state] of record.states.entries())
        stack = [...stack.slice(0, record.prefixes[i]), ...state.stack]
    assert.deepEqual(stack, saved.observation.stack)
    assert.equal(replayRun(saved.bundle, saved.indexSha256).status, 0)
    const lastPush = record.prefixes.indexOf(200)
    assert(lastPush >= 0)
    record.prefixes[lastPush]--
    const changed = publish(dir, index.schema, files)
    assert.throws(() => replay(changed.bundle, changed.indexSha256), incomplete)
})

test('an empty tuple is a node at the projection boundary, a scalar is a leaf', (t) => {
    const dir = scratch(t)
    for (const [head, n, status] of [
        ['70', 64, 0],
        ['6f00', 63, 0],
        ['6f00', 64, 2]
    ] as const) {
        const codeBocHex = encodeBoc([code(head + '6f01'.repeat(60), [1]), code('6f01'.repeat(n - 60))])
        const saved = save(dir, { ...program('empty'), codeBocHex, gasLimit: '1000000', fuel: 128 })
        assert.equal(saved.status, status)
        if (status === 2) {
            assert('stop' in saved)
            assert.equal(saved.stop.stage, 'projection')
        }
        assert.equal(replayRun(saved.bundle, saved.indexSha256).status, status)
    }
})

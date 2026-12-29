import { Ajv2020 } from 'ajv/dist/2020.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCellsFift } from '../../../../tvm-model/reference/fift/cells.ts'
import { CheckFailure, refusals, sources, stage } from '../consumer.ts'
import { Failure, hash, identity, model, parse, read, requireEvidence } from '../data.ts'
import { openBundle, publish } from '../files.ts'
import type { Checkers } from '../judgment.ts'
import type { Capture } from '../references.ts'
import { decodeBoc, encodeBoc } from './boc.ts'
import { replayCells, saveCells } from './bundle.ts'
import { corpus } from './corpus.ts'
import { candidate, request } from './gate.ts'
import { archived, fixtures, inspectPair } from './references.ts'
import { profile, type Candidate, type Observation, type Request } from './types.ts'
import { validateLean } from './validate.ts'
import { literal } from './witness.ts'

type Control = { id: string; stage: string; inputSha256: string; status: number; reason: string }
const schema = (n: string) => read<object>(join(model, 'schemas', n + '.schema.json'))
const ajv = new Ajv2020()
for (const n of ['cells-types', 'cells-request', 'capture']) ajv.addSchema(schema(n), n + '.schema.json')
const validDifferences = ajv.compile<{ input: Request; capture: Capture }[]>(schema('cells-differences'))
export const validPrograms = ajv.compile<Request[]>(schema('cells-programs'))

// These inputs are deliberately outside the claimed semantics. Preserve both
// raw answers, the first divergent field, and the exact supported prefix.
export function differences(): Control[] {
    const rows = read<unknown>(join(fixtures, 'differences.json'))
    requireEvidence(validDifferences(rows), 'Malformed runner deltas')
    const expected = [
        ['save-registers', 7, 0, 10, 'Repeated SAVECTR'],
        ['dict-first-create-short', '2278', '1278', 8, 'Gas exhausted between'],
        ['dict-second-create-short', '2278', '1778', 8, 'Gas exhausted between']
    ] as const
    return rows.map(({ input, capture }, i) => {
        const [name, lean, fift, steps, reason] = expected[i]
        const result = candidate(input),
            stop = result.outcome
        requireEvidence(
            input.case === name &&
                stop.kind === 'unsupported' &&
                stop.stage === 'execute' &&
                stop.steps === steps &&
                stop.reason.startsWith(reason),
            'Missing typed stop for ' + name
        )
        requireEvidence(
            capture.inputSha256 === identity(input) &&
                [capture.lean, capture.fift].every(
                    (r) => r.status === 0 && r.signal === null && r.error === undefined
                ),
            'Wrong delta input for ' + name
        )
        const a = validateLean(parse(capture.lean.stdout)) as { observation: Observation }
        const b = readCellsFift(capture.fift.stdout)
        const key = i === 0 ? 'exitCode' : 'gasConsumed'
        requireEvidence(a.observation?.[key] === lean && b[key] === fift, 'Changed donor delta for ' + name)
        return {
            id: name,
            stage: 'boundary',
            status: 2,
            reason: stop.reason,
            inputSha256: identity({ input, capture, trace: result.trace })
        }
    })
}

export function controls() {
    const fixtures = corpus()
    const sample = (id: string) => candidate(fixtures.find((x) => x.case === id)!)
    const falseClaims: Record<string, string> = {}
    const controls = differences()
    function refuse(id: string, name: string, change: (c: Candidate, o: Observation) => void) {
        const c = structuredClone(sample(name))
        requireEvidence(c.outcome.kind === 'halt', 'Incomplete control ' + name)
        const before = literal(c)
        change(c, c.outcome)
        const changed = literal(c)
        requireEvidence(changed !== before, 'Inactive control ' + id)
        falseClaims['WrongCell' + controls.length] = changed
        controls.push({
            id,
            stage: 'consumer',
            inputSha256: hash(changed),
            status: 3,
            reason: 'TypeMismatch'
        })
    }
    refuse('ordered-refs', 'ordered-build', (_, o) => {
        o.cells = structuredClone(o.cells)
        o.cells.at(-1)!.refs.reverse()
    })
    refuse('top-up-width', 'copy-7', (c) => {
        const rows = decodeBoc(c.input.codeBocHex)
        rows[1].bits += '0'
        c.input.codeBocHex = encodeBoc(rows)
    })
    refuse('changed-unused-payload', 'try-return', (c) => {
        const rows = decodeBoc(c.input.codeBocHex)
        rows[2].bits = '01110100'
        c.input.codeBocHex = encodeBoc(rows)
    })
    refuse('cursor', 'partial-slice', (c) => {
        const item = c.trace.states[2].stack.at(-1)!
        requireEvidence('slice' in item, 'Expected slice cursor')
        item.slice.bit++
    })
    refuse('load-alias', 'equal-rows', (c) => {
        c.trace.states[1].loaded = []
    })
    refuse('gas', 'alias-load', (_, o) => {
        o.gasConsumed = String(BigInt(o.gasConsumed) + 75n)
        o.gasRemaining = String(BigInt(o.gasRemaining) - 75n)
    })
    refuse('jump-target', 'jump-chain', (c) => {
        c.trace.states[2].cc = { code: { cell: 1, bit: 0, ref: 0 } }
    })
    refuse('saved-stack', 'call-args', (c) => {
        c.trace.frames[0].saved = [{ int: '99' }]
    })
    refuse('handler', 'rethrow', (c) => {
        c.trace.frames[3].c2 = null
    })
    refuse('saved-register', 'restore-registers', (c) => {
        c.trace.frames[1].c4 = null
    })
    refuse('lost-commit', 'commit-then-fail', (_, o) => {
        o.committed = false
        o.committedState = null
        o.commits = 0
    })
    refuse('invented-commit', 'discard-live', (_, o) => {
        o.committed = true
        o.committedState = { c4: o.liveC4, c5: 0 }
        o.commits = 1
    })
    refuse('dictionary-order', 'dict-min', (_, o) => {
        o.stack = [{ cell: 2 }, { int: '1' }, { int: '-1' }]
    })
    refuse('dictionary-key', 'dict-256-forty-two', (c) => {
        c.input.stack[0] = { int: '43' }
    })
    refuse('tuple-type', 'null-input', (_, o) => {
        o.tuples = [[{ int: '-9' }, { int: '0' }]]
    })
    refuse('exit', 'alternate-exit', (_, o) => {
        o.exitCode = 0
        o.vmRaw = -1
    })
    refuse('exception', 'short-store', (c) => {
        c.trace.events[1].exception = 7
    })
    refuse('disconnected', 'catch', (c) => {
        c.trace.states[3].c2 = null
    })

    const base = sample('empty').input
    for (const [id, body, reason] of [
        ['duplicate-key', '{"fuel":1,' + JSON.stringify(base).slice(1), 'INVALID_REQUEST'],
        [
            'exotic',
            JSON.stringify({ ...base, codeBocHex: 'b5ee9c72010101010002000800' }),
            'UNSUPPORTED_PROFILE'
        ],
        [
            'top-up',
            JSON.stringify({ ...base, codeBocHex: 'b5ee9c7201010101000300000180' }),
            'INVALID_REQUEST'
        ],
        ['cycle', JSON.stringify({ ...base, codeBocHex: 'b5ee9c7201010101000300010000' }), 'INVALID_REQUEST']
    ]) {
        try {
            request(body)
        } catch (e) {
            if (!(e instanceof Failure && e.status === 2 && e.code === reason)) throw e
            controls.push({ id, stage: 'request', inputSha256: hash(body), status: 2, reason })
            continue
        }
        throw new Failure(4, 'CONTROL_ACCEPTED', id)
    }
    const original = sample('commit-then-fail')
    const changed = structuredClone(archived(original.input)!.runs[0])
    const lean = JSON.parse(changed.lean.stdout)
    lean.observation.committedState.c4 = lean.observation.liveC4
    changed.lean.stdout = JSON.stringify(lean)
    const mismatch = inspectPair(original, changed)
    requireEvidence(mismatch.firstDifference?.path === '/committedState', 'Missed changed Lean snapshot')
    controls.push({
        id: 'rebound-runner',
        stage: 'reference',
        inputSha256: identity(changed),
        status: 4,
        reason: '/committedState'
    })

    const prefix = candidate({ ...sample('nested-calls').input, fuel: 3 })
    requireEvidence(prefix.outcome.kind === 'cutoff', 'Expected a live cutoff')
    controls.push({ id: 'cutoff', stage: 'run', inputSha256: identity(prefix), status: 5, reason: 'fuel' })
    const proposal = sample('dict-max')
    requireEvidence(proposal.outcome.kind === 'halt', 'Missing reindexed control')
    const wrong = { ...proposal.outcome, stack: [{ cell: 1 }, { int: '0' }, { int: '-1' }] }
    controls.push({
        id: 'reindexed',
        stage: 'verify',
        inputSha256: identity(wrong),
        status: 3,
        reason: 'TypeMismatch'
    })
    return {
        falseClaims,
        proposal,
        wrong,
        prefix,
        report: { schema: 'tvm.cells-controls.v1', profile, controls }
    }
}

export function checkControls(tools: Checkers) {
    const { falseClaims, proposal, wrong, report, prefix } = controls()
    const { files } = sources([])
    stage(files, falseClaims, (dir, audit) => {
        try {
            refusals(dir, tools.checker, Object.keys(falseClaims))
        } finally {
            audit('consumer')
        }
    })
    const scratch = mkdtempSync(join(tmpdir(), 'cells-negative-'))
    try {
        const cut = saveCells(scratch, 'prove', Buffer.from(JSON.stringify(prefix.input)), tools)
        requireEvidence(
            cut.status === 5 &&
                cut.proof === 'inconclusive' &&
                cut.traceVerification === 'checked' &&
                cut.coreRecheck === 'checked',
            'Cutoff was not checked as a prefix'
        )
        const good = saveCells(scratch, 'prove', Buffer.from(JSON.stringify(proposal.input)), tools)
        requireEvidence(
            good.status === 0 && good.comparison === 'matched',
            'Missing positive dictionary control'
        )
        const { expected, records } = openBundle(good.bundle, good.indexSha256)
        const data = Object.fromEntries(expected.map((n, i) => [n, parse(records[i])])) as Record<
            string,
            Record<string, unknown>
        >
        const proof = data['proof.json'],
            cases = proof.cases as { outcomeSha256: string }[]
        cases[0].outcomeSha256 = identity(wrong)
        data['report.json'].proofSha256 = identity(proof)
        const forged = publish(scratch, 'tvm.index.v1', { ...data, 'observation.json': wrong })
        const { bundle, indexSha256: pin } = forged
        try {
            replayCells(bundle, pin, openBundle(bundle, pin), undefined, tools)
        } catch (e) {
            if (e instanceof CheckFailure && e.status === 3 && e.message.includes('TypeMismatch'))
                return report
            throw e
        }
        throw new Failure(4, 'CONTROL_ACCEPTED', 'Accepted a reindexed dictionary observation')
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
}

import { join } from 'node:path'
import { readCellsFift, type ProjectedValue } from '../../../../tvm-model/reference/fift/cells.ts'
import { canonical, digest, Failure, identity, model, parse, read, requireEvidence } from '../data.ts'
import { fits } from '../profile.ts'
import { runnerFields, validReferences, type References } from '../reference-set.ts'
import { lock } from '../sources.ts'
import type { Capture } from '../references.ts'
import { type Cell, cellInfo, decodeBoc } from './boc.ts'
import { suffix } from './machine.ts'
import { profile, type Candidate, type Item, type Observation, type Request } from './types.ts'
import { validateLean } from './validate.ts'

export const fixtures = join(model, 'fixtures', profile)
const adapter = join(model, 'reference/lean/Cells.lean')
const captureFile = join(fixtures, 'captures.json')
type Value = ProjectedValue | { nan: true }
type Lean = {
    steps: number
    observation: {
        vmRaw: number
        exitCode: number
        gasConsumed: string
        gasRemaining: string
        stack: Value[]
        committed: boolean
        liveC4: string
        liveC5: string
        committedState: { c4: string; c5: string } | null
    }
}
const outside = (why: string): never => {
    throw new Failure(2, 'UNSUPPORTED_PROFILE', why)
}

// Canonicalize by structural equality in ordered depth-first traversal.
// Distinct physical indices and different BoC orderings may denote one DAG.
// Lean exposes the full value. Fift exposes a representation hash only.
function shape(rows: Cell[], root: Cell) {
    const table: Cell[] = [],
        seen = new Map<Cell, number>()
    function visit(row: Cell): number {
        const previous = seen.get(row)
        if (previous !== undefined) return previous
        const refs = row.refs.map((i) => visit(rows[i]))
        let id = table.findIndex(
            (x) =>
                x.bits === row.bits && x.refs.length === refs.length && x.refs.every((r, i) => r === refs[i])
        )
        if (id === -1) id = table.push({ bits: row.bits, refs }) - 1
        if (table.length > 64) outside('A projected value needs more than 64 cells')
        seen.set(row, id)
        return id
    }
    const rootId = visit(root)
    return { table, root: rootId, ...cellInfo(table)[rootId] }
}

function leanCell(hex: string) {
    const cells = decodeBoc(hex)
    return shape(cells, cells[0])
}

function leanValue(x: Value): unknown {
    if ('int' in x) requireEvidence(fits(BigInt(x.int)), 'Out-of-range Lean integer')
    if ('tuple' in x) return { tuple: x.tuple.map(leanValue) }
    if ('cell' in x) return { cell: leanCell(x.cell) }
    if ('builder' in x) return { builder: leanCell(x.builder) }
    if ('slice' in x) return { slice: leanCell(x.slice) }
    return x
}

// A tuple can duplicate an earlier tuple, so bounding the length of the
// table alone does not bound the cost of expanding a runner's stack.
export function projection(o: Observation) {
    let count = 0
    const cache = new Map<Cell, ReturnType<typeof shape>>()
    function describe(row: Cell) {
        let s = cache.get(row)
        if (!s) {
            s = shape(o.cells, row)
            cache.set(row, s)
        }
        return s
    }
    function value(v: Item, hashOnly: boolean, depth: number): unknown {
        if (depth > 64 || ++count > 8192) outside('Stack projection exceeds the tuple depth or size limit')
        if ('cont' in v) return outside('Final continuations have no common runner projection')
        if ('tuple' in v) return { tuple: o.tuples[v.tuple].map((x) => value(x, hashOnly, depth + 1)) }
        if ('int' in v || 'null' in v) return v
        const tag = 'builder' in v ? 'builder' : 'slice' in v ? 'slice' : 'cell'
        const row = 'cell' in v ? o.cells[v.cell] : 'slice' in v ? suffix(o.cells, v.slice) : v.builder
        const info = describe(row)
        return { [tag]: hashOnly ? info.hash : info }
    }
    const stack = o.stack.map((v) => value(v, false, 0))
    count = 0
    const hashes = o.stack.map((v) => value(v, true, 0))
    const cell = (id: number) => describe(o.cells[id])
    const c = o.committedState
    return {
        stack,
        hashes,
        liveC4: cell(o.liveC4),
        liveC5: cell(o.liveC5),
        committedState: c ? { c4: cell(c.c4), c5: cell(c.c5) } : null,
        c4Hash: cell(c?.c4 ?? 0).hash,
        c5Hash: cell(c?.c5 ?? 0).hash
    }
}

export function inspectPair(c: Candidate, capture: Capture) {
    const { input, trace, outcome: o } = c
    requireEvidence(
        o.kind === 'halt' && capture.inputSha256 === identity(input),
        'Wrong or incomplete cells request'
    )
    for (const result of [capture.lean, capture.fift])
        requireEvidence(
            result.status === 0 && result.signal === null && result.error === undefined,
            'Runner did not finish'
        )
    const lean = validateLean(parse(capture.lean.stdout)) as Lean
    requireEvidence(lean.observation && lean.steps <= input.fuel, 'Incomplete Lean run')
    const a = lean.observation,
        b = readCellsFift(capture.fift.stdout)
    requireEvidence(
        a.vmRaw === -1 - a.exitCode &&
            BigInt(a.gasConsumed) + BigInt(a.gasRemaining) === BigInt(input.gasLimit) &&
            a.committed === (a.committedState !== null),
        'Inconsistent Lean exit, gas or commit'
    )
    const expected = projection(o)
    const actual = a.stack.map(leanValue)
    const live4 = leanCell(a.liveC4),
        live5 = leanCell(a.liveC5)
    const snapshot = a.committedState
        ? { c4: leanCell(a.committedState.c4), c5: leanCell(a.committedState.c5) }
        : null
    type Difference = { path: string; source: 'lean' | 'fift'; expected: string; actual: string }
    const differences: Difference[] = []
    function field(path: string, x: unknown, y: unknown, source: Difference['source'] = 'lean') {
        if (!differences.length && canonical(x) !== canonical(y))
            differences.push({ path, source, expected: canonical(x), actual: canonical(y) })
    }
    field('/exitCode', o.exitCode, a.exitCode)
    field('/exitCode', o.exitCode, b.exitCode, 'fift')
    field('/vmRaw', o.vmRaw, a.vmRaw)
    field('/stack/length', expected.stack.length, actual.length)
    field('/stack/length', expected.stack.length, b.stack.length, 'fift')
    for (const [i, x] of expected.stack.entries()) {
        field('/stack/' + i, x, actual[i])
        field('/stack/' + i, expected.hashes[i], b.stack[i], 'fift')
    }
    field('/gasConsumed', o.gasConsumed, a.gasConsumed)
    field('/gasConsumed', o.gasConsumed, b.gasConsumed, 'fift')
    field('/gasRemaining', o.gasRemaining, a.gasRemaining)
    field('/committed', o.committed, a.committed)
    field('/liveC4', expected.liveC4, live4)
    field('/liveC5', expected.liveC5, live5)
    field('/committedState', expected.committedState, snapshot)
    field('/c4Hash', expected.c4Hash, b.c4Hash, 'fift')
    field('/c5Hash', expected.c5Hash, b.c5Hash, 'fift')
    field('/steps', trace.events.length, lean.steps)
    return {
        comparison: differences.length ? 'mismatch' : 'matched',
        firstDifference: differences[0] ?? null,
        runners: runnerFields
    }
}

export function compare(c: Candidate, refs?: References) {
    if (!refs) return { comparison: 'not-run', firstDifference: null, runners: null }
    try {
        return inspectPair(c, refs.runs[0])
    } catch {
        return { comparison: 'incomplete', firstDifference: null, runners: runnerFields }
    }
}

export function archive() {
    const refs = read<unknown>(captureFile)
    requireEvidence(
        digest(captureFile) === lock.evidence['fixtures/' + profile + '/captures.json'] &&
            validReferences(refs) &&
            refs.origin === 'pinned',
        'Invalid cells archive'
    )
    return refs
}
export function archived(input: Request) {
    const refs = archive(),
        key = identity(input)
    const pair = refs.runs.find((x) => x.inputSha256 === key)
    return pair ? { ...refs, runs: [pair] } : undefined
}

export function readPairs(value: unknown, cases: Request[], fift?: string) {
    requireEvidence(
        validReferences(value) && value.runs.length === cases.length,
        'Incomplete cell references'
    )
    requireEvidence(
        value.adapterSha256 === digest(adapter) &&
            value.binaries.lean === lock.lean.leanSha256 &&
            value.binaries.lake === lock.lean.lakeSha256,
        'Different Lean adapter or binary'
    )
    if (value.origin === 'pinned') {
        const expected = cases.length === 1 ? archived(cases[0]) : archive()
        requireEvidence(expected && canonical(value) === canonical(expected), 'Changed pinned cell capture')
        requireEvidence(!fift || value.binaries.fift === fift, 'Unexpected archive Fift identity')
    } else
        requireEvidence(
            value.binaries.fift === (fift ?? lock.fift.referenceBuildSha256),
            'Wrong Fift identity'
        )
    for (const [i, input] of cases.entries())
        requireEvidence(identity(input) === value.runs[i].inputSha256, 'Misbound capture for ' + input.case)
    return value
}

import { Ajv2020 } from 'ajv/dist/2020.js'
import { join } from 'node:path'
import { readFift } from '../../../../tvm-model/reference/fift/read.ts'
import { canonical, digest, hash, identity, parse, read, requireEvidence } from '../data.ts'
import { fits } from '../profile.ts'
import { validReferences, type References } from '../reference-set.ts'
import type { Capture } from '../references.ts'
import { effectiveFiftSha256, lock, referenceOutputBytes } from '../sources.ts'
import { decodeBoc } from './boc.ts'
import { adapterDigest, invocation } from './capture.ts'
import { addressBoc, fixtures } from './corpus.ts'
import type { ActonCall } from './acton.ts'
import { pretty } from './decode.ts'
import { example, schema } from './validate.ts'
import { type Candidate, type Request, profile } from './types.ts'

type Site =
    | 'return'
    | 'jump'
    | 'halt'
    | { op: string; bits: number; refs: number; span: number; costBits: number; word: string }
type Lean = {
    invocation: string
    inputs: string[]
    exitCode: number
    gasConsumed: string
    stack: string[]
    committed: boolean
    c4: string
    c5: string
    steps: { height: number; paid: number; site: Site }[]
}
const validLean = new Ajv2020().compile<Lean>(schema('lean'))
const captureFile = join(fixtures, 'captures.json')
const fields = ['exitCode', 'gasConsumed', 'stack']
const runners = {
    lean: { version: lock.lean.version, fields: [...fields, 'committed', 'c4', 'c5', 'steps'] },
    fift: { version: 19, mode: 1085, fields: [...fields, 'c4', 'c5'], unobserved: ['committed', 'steps'] },
    acton: {
        version: '1.2.1',
        fields: [...fields, 'methodId'],
        unobserved: ['committed', 'c4', 'c5', 'steps']
    }
}
export type Difference = { path: string; source: 'lean' | 'fift' | 'acton'; expected: string; actual: string }

// Check the arguments the two adapters actually decoded. Relabelling an
// archive or moving a raw output to a different request cannot change them.
// Authenticity of the capture still depends on the external receipt pin.
function outputs(input: Request, capture: Capture, tag?: string) {
    requireEvidence(capture.inputSha256 === identity(input), 'Wrong or incomplete getter request')
    for (const result of [capture.lean, capture.fift]) {
        requireEvidence(
            result.status === 0 &&
                result.signal === null &&
                result.error === undefined &&
                Buffer.byteLength(result.stdout) <= referenceOutputBytes &&
                Buffer.byteLength(result.stderr) <= referenceOutputBytes,
            'Getter runner did not finish' + (result.error ? ' (' + result.error + ')' : '')
        )
    }
    const a = parse(capture.lean.stdout)
    requireEvidence(
        validLean(a) && a.steps.length <= input.fuel && a.stack.every((x) => fits(BigInt(x))),
        'Malformed Lean getter response'
    )
    const cells = [input.codeBocHex, input.dataBocHex, addressBoc(input.address).toString('hex')].map(
        (hex) => decodeBoc(hex).rootHash
    )
    const args = [...input.args, String(input.methodId)]
    const expected = [...cells, input.balance, ...args]
    const labels = ['CODE', 'DATA', 'ADDRESS', 'BALANCE', ...args.map(() => 'ARG')]
    const prefix =
        'INVOCATION\t' + a.invocation + '\n' + expected.map((v, i) => labels[i] + '\t' + v + '\n').join('')
    requireEvidence(
        (!tag || a.invocation === tag) &&
            a.invocation.split('/')[1] === capture.inputSha256 &&
            canonical(a.inputs) === canonical(expected) &&
            capture.fift.stdout.startsWith(prefix),
        'Different getter invocation or runner inputs'
    )
    const b = readFift(capture.fift.stdout.slice(prefix.length))
    return { a, b, data: cells[1] }
}

export function inspectPair(
    c: Candidate,
    capture: Capture,
    acton: ActonCall = example(c.input.case).acton,
    tag?: string
) {
    const { input, trace, outcome: o } = c
    requireEvidence(o.kind === 'halt', 'Wrong or incomplete getter request')
    const { a, b, data } = outputs(input, capture, tag)
    const fiftStack = b.stack.map((x) => {
        requireEvidence('int' in x, 'Non-integer Fift result')
        return x.int
    })
    requireEvidence(
        a.steps.at(-1)?.site === 'halt' &&
            String(a.steps.at(-1)?.paid) === a.gasConsumed &&
            a.steps.at(-1)?.height === a.stack.length,
        'Incomplete Lean getter trace'
    )
    let paid = 0
    for (const [i, s] of a.steps.entries()) {
        requireEvidence(
            s.paid >= paid && (s.site !== 'halt' || i === a.steps.length - 1),
            'Inconsistent Lean getter step'
        )
        paid = s.paid
    }
    const differences: Difference[] = []
    function field(path: string, x: unknown, y: unknown, source: Difference['source'] = 'lean') {
        if (!differences.length && canonical(x) !== canonical(y))
            differences.push({ path, source, expected: canonical(x), actual: canonical(y) })
    }
    // Compare each decoded word and both cursor bounds before the final
    // projection. Equal endpoints cannot conceal a different helper path.
    field('/steps/length', trace.events.length, a.steps.length)
    for (const [i, { instruction: d }] of trace.events.entries()) {
        const before = trace.states[i].pc,
            after = trace.states[i + 1]
        let site: Site
        if (typeof d === 'string') site = d
        else {
            requireEvidence(typeof before !== 'string', 'Missing getter cursor')
            site = {
                op: pretty(d),
                bits: before.end - before.bit,
                refs: before.refEnd - before.ref,
                span: d.span,
                costBits: d.costBits,
                word: String(BigInt('0x' + d.hex))
            }
        }
        field('/steps/' + i + '/site', site, a.steps[i]?.site)
        field('/steps/' + i + '/height', after.stack.length, a.steps[i]?.height)
        field('/steps/' + i + '/paid', after.paid, a.steps[i]?.paid)
    }
    field('/methodId', input.methodId, acton.methodId, 'acton')
    const peers = [
        ['lean', a],
        ['fift', { ...b, stack: fiftStack }],
        ['acton', acton]
    ] as const
    for (const [source, r] of peers) {
        field('/exitCode', o.exitCode, r.exitCode, source)
        field('/stack/length', o.stack.length, r.stack.length, source)
        for (const [i, x] of o.stack.entries()) field('/stack/' + i, x, r.stack[i], source)
        field('/gasConsumed', o.gasConsumed, r.gasConsumed, source)
    }
    field('/committed', o.committed, a.committed)
    const empty = hash(Buffer.from([0, 0]))
    field('/c4', data, a.c4)
    field('/c4', data, b.c4Hash, 'fift')
    field('/c5', empty, a.c5)
    field('/c5', empty, b.c5Hash, 'fift')
    return {
        comparison: differences.length ? 'mismatch' : 'matched',
        firstDifference: differences[0] ?? null,
        runners
    }
}

export function compare(c: Candidate, refs?: References) {
    if (!refs) return { comparison: 'not-run', firstDifference: null, runners: null }
    try {
        return inspectPair(c, refs.runs[0], undefined, invocation(refs.origin, c.input, refs.binaries.fift))
    } catch {
        return { comparison: 'incomplete', firstDifference: null, runners: null }
    }
}

export function archive() {
    const refs = read<unknown>(captureFile)
    requireEvidence(
        digest(captureFile) === lock.evidence['fixtures/' + profile + '/captures.json'] &&
            validReferences(refs) &&
            refs.origin === 'pinned',
        'Invalid getter archive'
    )
    return refs
}
export function archived(input: Request) {
    const refs = archive(),
        key = identity(input)
    const record = refs.runs.find((x) => x.inputSha256 === key)
    return record ? { ...refs, runs: [record] } : undefined
}
export function readPairs(value: unknown, inputs: Request[], fift?: string) {
    requireEvidence(
        validReferences(value) && value.runs.length === inputs.length,
        'Incomplete getter references'
    )
    requireEvidence(
        value.adapterSha256 === adapterDigest() &&
            value.binaries.lean === lock.lean.leanSha256 &&
            value.binaries.lake === lock.lean.lakeSha256,
        'Different getter adapters or binaries'
    )
    if (value.origin === 'pinned') {
        const expected = inputs.length === 1 ? archived(inputs[0]) : archive()
        requireEvidence(expected && canonical(value) === canonical(expected), 'Changed pinned getter capture')
        requireEvidence(!fift || value.binaries.fift === fift, 'Unexpected archive Fift identity')
    } else requireEvidence(value.binaries.fift === effectiveFiftSha256(fift), 'Wrong Fift identity')
    for (const [i, x] of inputs.entries()) {
        requireEvidence(identity(x) === value.runs[i].inputSha256, 'Misbound capture for ' + x.case)
        try {
            outputs(x, value.runs[i], invocation(value.origin, x, value.binaries.fift))
        } catch (e) {
            requireEvidence(false, x.case + ' ' + String(e))
        }
    }
    return value
}

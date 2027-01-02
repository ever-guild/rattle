import { Ajv2020 } from 'ajv/dist/2020.js'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { digest, Failure, identity, model, parse, read, requireEvidence } from '../data.ts'
import { openBundle, publish } from '../files.ts'
import { type Checkers, type Judgment, judge, recordedJudgment } from '../judgment.ts'
import { captureAll, type References } from '../reference-set.ts'
import { checkEvidence, lock } from '../sources.ts'
import { assumptions, candidate, contract, environment, prepare, request } from './gate.ts'
import { archived, compare, readPairs } from './references.ts'
import { profile, type Candidate, type Observation, type Trace } from './types.ts'
import { validateOutcome, validateRecord } from './validate.ts'

type Mode = 'run' | 'prove' | 'compare'
const schema = (name: string) => read<object>(join(model, 'schemas', 'cells-' + name + '.schema.json'))
const ajv = new Ajv2020()
export const validProof = ajv.compile<Judgment>(schema('proof'))
const validReport = ajv.compile<{ mode: Mode; referenceFailure?: string }>(schema('report'))
const skipped: Judgment = {
    checkerSha256: null,
    coreCheckerSha256: null,
    proof: 'not-run',
    coreRecheck: 'not-run'
}
type Prepared = ReturnType<typeof prepare>

// A stack commonly changes only at its top. Retain the longest equal
// bottom prefix of the previous state and store just the new suffix.
// Replay rebuilds this representation from execution, never from untrusted
// prefix counts. AnTT and the proof digest still see every complete state.
function record(trace: Trace) {
    const prefixes: number[] = []
    const states = trace.states.map((state, i) => {
        const previous = trace.states[i - 1]?.stack ?? []
        let keep = 0
        while (
            keep < previous.length &&
            keep < state.stack.length &&
            isDeepStrictEqual(previous[keep], state.stack[keep])
        )
            keep++
        prefixes.push(keep)
        return { ...state, stack: state.stack.slice(keep) }
    })
    return validateRecord({ ...trace, schema: 'tvm.cells-trace-delta.v1', prefixes, states })
}

function documents(
    mode: Mode,
    c: Candidate,
    p: Prepared | undefined,
    verdict: Judgment,
    refs?: References,
    failed = false
) {
    const { input, trace, outcome } = c
    const halted = outcome.kind === 'halt'
    requireEvidence(
        !failed || (halted && mode !== 'run' && refs?.origin !== 'fresh'),
        'Unexpected capture failure'
    )
    const proof = p ? { ...p.statement, ...verdict } : null
    const comparison = failed
        ? {
              comparison: 'incomplete',
              referenceFailure: 'FRESH_CAPTURE_FAILED',
              firstDifference: null,
              runners: null
          }
        : compare(c, refs)
    const checked = verdict.proof === 'checked' && verdict.coreRecheck === 'checked'
    const rejected = verdict.proof === 'rejected' || verdict.coreRecheck === 'rejected'
    const status =
        outcome.kind === 'unsupported'
            ? 2
            : !halted
              ? 5
              : rejected
                ? 3
                : mode === 'prove' && !checked
                  ? 5
                  : comparison.comparison === 'mismatch'
                    ? 4
                    : comparison.comparison === 'incomplete'
                      ? 5
                      : 0
    const report = {
        schema: 'tvm.cells-report.v1',
        profile,
        mode,
        scope: halted ? 'complete ordinary cell run' : 'ordinary cell prefix',
        assumptions,
        requestSha256: identity(input),
        profileSha256: identity(contract),
        environmentSha256: identity(environment),
        sourcesLockSha256: identity(lock),
        proofSha256: proof ? identity(proof) : null,
        terminal: outcome.kind,
        steps: trace.events.length,
        events: trace.events.length,
        instructions: trace.events.filter((e) => e.instruction?.bits.length).length,
        proof: halted || mode !== 'prove' ? verdict.proof : 'inconclusive',
        coreRecheck: verdict.coreRecheck,
        traceVerification: verdict.proof,
        proofRoots: checked && proof ? proof.roots : [],
        ...comparison,
        replay: [
            'replay',
            '--bundle',
            '<bundle>',
            '--index-sha256',
            '<external-sha256>',
            ...(refs?.origin === 'fresh' && refs.binaries.fift !== lock.fift.referenceBuildSha256
                ? ['--fift-sha256', '<external-fift-sha256>']
                : []),
            '--json'
        ],
        status
    }
    requireEvidence(
        (!proof || validProof(proof)) && validReport(report),
        'Invalid cells proof or report contract'
    )
    const files: Record<string, unknown> = {
        'profile.json': contract,
        'environment.json': environment,
        'lock.json': lock,
        'request.json': input,
        'trace.json': record(trace),
        'report.json': report,
        [halted ? 'observation.json' : 'stop.json']: outcome,
        ...(proof ? { 'proof.json': proof } : {}),
        ...(refs ? { 'references.json': refs } : {})
    }
    return { files, report }
}

export function saveCells(
    parent: string,
    mode: Mode,
    raw: Buffer,
    tools?: Checkers,
    sources?: string,
    fift?: string
) {
    checkEvidence()
    const c = candidate(request(raw)),
        { input, outcome } = c
    const p = mode !== 'run' && outcome.kind !== 'unsupported' ? prepare([c]) : undefined
    if (mode === 'prove' && !tools) throw new Failure(5, 'MISSING_CHECKERS', 'Missing AnTT tools')
    const result = mode === 'prove' && p ? judge(p, tools!) : { judgment: skipped }
    let refs: References | undefined, referenceMessage: string | undefined
    if (p && outcome.kind === 'halt') {
        if (mode === 'compare' && !sources)
            throw new Failure(5, 'MISSING_SOURCES', 'Set TVM_SOURCES or use --sources DIR')
        if (sources) {
            try {
                refs = readPairs(captureAll([input], sources, fift), [input], fift)
            } catch (e) {
                referenceMessage = String(e)
            }
        }
        if (!refs) {
            refs = archived(input)
            if (refs) readPairs(refs, [input], sources ? undefined : fift)
        }
    }
    const { files, report } = documents(mode, c, p, result.judgment, refs, referenceMessage !== undefined)
    return {
        ...report,
        ...publish(parent, p ? 'tvm.index.v1' : 'tvm.run-index.v1', files),
        ...(outcome.kind === 'halt' ? { observation: outcome } : { stop: outcome }),
        message: result.message,
        referenceMessage
    }
}

function replayCandidate(bytes: Buffer) {
    try {
        return candidate(request(bytes))
    } catch (error) {
        if (error instanceof Failure && error.status === 2)
            throw new Failure(5, 'INCOMPLETE_EVIDENCE', 'Invalid saved cell request: ' + error.message)
        throw error
    }
}

export function replayCells(
    bundle: string,
    pin: string,
    opened: ReturnType<typeof openBundle>,
    fift?: string,
    tools?: Checkers
) {
    const { index, expected: names, records } = opened
    const saved = Object.fromEntries(names.map((path, i) => [path, parse(records[i])]))
    const c = replayCandidate(records[names.indexOf('request.json')]),
        { input, outcome } = c
    const recorded = saved['report.json']
    requireEvidence(validReport(recorded), 'Invalid cells report')
    const { mode } = recorded,
        failed = recorded.referenceFailure !== undefined
    const p = mode !== 'run' && outcome.kind !== 'unsupported' ? prepare([c]) : undefined
    requireEvidence(index.schema === (p ? 'tvm.index.v1' : 'tvm.run-index.v1'), 'Wrong cell index kind')
    requireEvidence(!tools || p, 'No cell proof statement to verify')
    const refs = Object.hasOwn(saved, 'references.json')
        ? readPairs(saved['references.json'], [input], failed ? undefined : fift)
        : undefined
    if (!p || outcome.kind !== 'halt')
        requireEvidence(!refs && !fift, 'Unexpected comparison for a cell prefix or candidate')
    else {
        requireEvidence(refs || !archived(input), 'Missing known cell pair')
        requireEvidence(mode !== 'compare' || failed || refs?.origin === 'fresh', 'Missing fresh comparison')
        requireEvidence(!fift || refs || failed, 'Unexpected Fift pin')
    }
    let verdict = skipped
    if (p) {
        const proof = saved['proof.json']
        requireEvidence(validProof(proof), 'Invalid saved cell proof')
        if (mode === 'prove') verdict = recordedJudgment(proof)
        if (tools)
            requireEvidence(
                (!verdict.checkerSha256 || digest(tools.checker) === verdict.checkerSha256) &&
                    (!verdict.coreCheckerSha256 || digest(tools.core) === verdict.coreCheckerSha256),
                'Different AnTT checkers'
            )
    }
    const { files, report } = documents(mode, c, p, verdict, refs, failed)
    requireEvidence(names.length === Object.keys(files).length, 'Wrong cell bundle membership')
    for (const path of names) {
        if (isDeepStrictEqual(saved[path], files[path])) continue
        if (tools && path === 'observation.json' && outcome.kind === 'halt') {
            const wrong = validateOutcome(saved[path])
            requireEvidence(wrong.kind === 'halt', 'Invalid saved terminal')
            prepare([{ ...c, outcome: wrong as Observation }]).check(tools)
            throw new Failure(4, 'WRONG_OBSERVATION', 'Different proposed cell observation')
        }
        throw new Failure(5, 'INCOMPLETE_EVIDENCE', path + ' does not follow from the cell request')
    }
    const where = { bundle, indexSha256: pin }
    if (!tools || !p)
        return {
            ...report,
            ...where,
            replayed: true,
            proof: 'not-run',
            coreRecheck: 'not-run',
            traceVerification: 'not-run',
            proofRoots: []
        }
    const fresh = judge(p, tools)
    openBundle(bundle, pin)
    const current = documents('prove', c, p, fresh.judgment, refs, failed)
    return { ...current.report, ...where, verified: current.report.status === 0, message: fresh.message }
}

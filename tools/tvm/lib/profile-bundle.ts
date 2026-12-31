import { Ajv2020 } from 'ajv/dist/2020.js'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { digest, Failure, identity, model, parse, read, requireEvidence } from './data.ts'
import { openBundle, publish } from './files.ts'
import { type Checkers, type Judgment, judge, recordedJudgment } from './judgment.ts'
import type { References } from './reference-set.ts'
import { checkEvidence, lock } from './sources.ts'

type Mode = 'run' | 'prove' | 'compare'
type Prepared = {
    statement: { roots: string[] }
    check: (tools: Checkers) => { checkerSha256: string; coreCheckerSha256: string }
}
type Execution = {
    input: { case: string }
    trace: { events: unknown[] }
    outcome: { kind: 'halt' | 'cutoff' | 'unsupported' }
}
type Config<C extends Execution> = {
    name: string
    profile: string
    scope: string
    contract: object
    environment: object
    assumptions: string[]
    request: (bytes: Buffer) => C['input']
    candidate: (input: C['input']) => C
    prepare: (cases: C[]) => Prepared
    record: (trace: C['trace']) => unknown
    count: (trace: C['trace']) => number
    terminal: (value: unknown) => C['outcome']
    archived: (input: C['input']) => References | undefined
    capture: (c: C, sources: string, fift?: string) => References
    readPairs: (value: unknown, inputs: C['input'][], fift?: string) => References
    compare: (c: C, refs?: References) => { comparison: string; firstDifference: unknown; runners: unknown }
}
const skipped: Judgment = {
    checkerSha256: null,
    coreCheckerSha256: null,
    proof: 'not-run',
    coreRecheck: 'not-run'
}

// All wider profiles use the same order of proof, capture and replay.
// Each profile owns the trace representation and its typed comparisons.
export function profileBundle<C extends Execution>(config: Config<C>) {
    const {
        name,
        profile,
        scope,
        assumptions,
        contract,
        environment,
        request,
        candidate,
        prepare,
        archived,
        readPairs,
        compare,
        record
    } = config
    const schema = (kind: string) => read<object>(join(model, 'schemas', name + '-' + kind + '.schema.json'))
    const ajv = new Ajv2020()
    const validProof = ajv.compile<Judgment>(schema('proof'))
    const validReport = ajv.compile<{ mode: Mode; referenceFailure?: string }>(schema('report'))
    function documents(
        mode: Mode,
        c: C,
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
            schema: 'tvm.' + name + '-report.v1',
            profile,
            mode,
            scope: halted ? 'complete ' + scope + ' run' : scope + ' prefix',
            assumptions,
            requestSha256: identity(input),
            profileSha256: identity(contract),
            environmentSha256: identity(environment),
            sourcesLockSha256: identity(lock),
            proofSha256: proof ? identity(proof) : null,
            terminal: outcome.kind,
            steps: trace.events.length,
            events: trace.events.length,
            instructions: config.count(trace),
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
            'Invalid profile proof or report contract'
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

    function save(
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
                    refs = readPairs(config.capture(c, sources, fift), [input], fift)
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
                throw new Failure(5, 'INCOMPLETE_EVIDENCE', 'Invalid saved profile request: ' + error.message)
            throw error
        }
    }

    function replay(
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
        requireEvidence(validReport(recorded), 'Invalid profile report')
        const { mode } = recorded,
            failed = recorded.referenceFailure !== undefined
        const p = mode !== 'run' && outcome.kind !== 'unsupported' ? prepare([c]) : undefined
        requireEvidence(
            index.schema === (p ? 'tvm.index.v1' : 'tvm.run-index.v1'),
            'Wrong profile index kind'
        )
        requireEvidence(!tools || p, 'No profile proof statement to verify')
        const refs = Object.hasOwn(saved, 'references.json')
            ? readPairs(saved['references.json'], [input], failed ? undefined : fift)
            : undefined
        if (!p || outcome.kind !== 'halt')
            requireEvidence(!refs && !fift, 'Unexpected comparison for a profile prefix or candidate')
        else {
            requireEvidence(refs || !archived(input), 'Missing known reference pair')
            requireEvidence(
                mode !== 'compare' || failed || refs?.origin === 'fresh',
                'Missing fresh comparison'
            )
            requireEvidence(!fift || refs || failed, 'Unexpected Fift pin')
        }
        let verdict = skipped
        if (p) {
            const proof = saved['proof.json']
            requireEvidence(validProof(proof), 'Invalid saved profile proof')
            if (mode === 'prove') verdict = recordedJudgment(proof)
            if (tools)
                requireEvidence(
                    (!verdict.checkerSha256 || digest(tools.checker) === verdict.checkerSha256) &&
                        (!verdict.coreCheckerSha256 || digest(tools.core) === verdict.coreCheckerSha256),
                    'Different AnTT checkers'
                )
        }
        const { files, report } = documents(mode, c, p, verdict, refs, failed)
        requireEvidence(names.length === Object.keys(files).length, 'Wrong profile bundle membership')
        for (const path of names) {
            if (isDeepStrictEqual(saved[path], files[path])) continue
            if (tools && path === 'observation.json' && outcome.kind === 'halt') {
                const wrong = config.terminal(saved[path])
                requireEvidence(wrong.kind === 'halt', 'Invalid saved terminal')
                prepare([{ ...c, outcome: wrong }]).check(tools)
                throw new Failure(4, 'WRONG_OBSERVATION', 'Different proposed profile observation')
            }
            throw new Failure(5, 'INCOMPLETE_EVIDENCE', path + ' does not follow from the profile request')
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

    return { save, replay, validProof }
}

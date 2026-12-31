import { Ajv2020 } from 'ajv/dist/2020.js'
import { join } from 'node:path'
import { CheckFailure } from '../consumer.ts'
import { canonical, digest, Failure, identity, parse, read, requireEvidence } from '../data.ts'
import { groupCoverage } from '../groups.ts'
import { checkInventory, coverageFile } from '../inventory.ts'
import type { Checkers } from '../judgment.ts'
import type { References } from '../reference-set.ts'
import { rebuild } from './build.ts'
import { validProof } from './bundle.ts'
import { capture } from './capture.ts'
import { checkControls, controls } from './controls.ts'
import { corpus, fixtures } from './corpus.ts'
import { coverage, programs } from './coverage.ts'
import { ids } from './decode.ts'
import { candidate, prepare } from './gate.ts'
import { archive, inspectPair, readPairs } from './references.ts'
import { profile, type Candidate } from './types.ts'
import { schema } from './validate.ts'

export const requiredIds = [...ids]
const ajv = new Ajv2020()
const validControls = ajv.compile(schema('controls'))
const validPrograms = ajv.compile(schema('programs'))
const validCoverage = ajv.compile(schema('coverage'))
ajv.addSchema(schema('coverage'), 'getter-coverage.schema.json')
const validInventory = ajv.compile(schema('inventory'))

export class Difference extends Failure {
    input: Candidate['input']
    prefix: Candidate['trace']
    firstDifference: ReturnType<typeof inspectPair>['firstDifference']
    constructor(c: Candidate, diff: ReturnType<typeof inspectPair>['firstDifference']) {
        super(4, 'QUALIFICATION_MISMATCH', c.input.case + ' differs at ' + diff?.path)
        this.input = c.input
        this.prefix = c.trace
        this.firstDifference = diff
    }
}

export function compareRuns(cases: Candidate[], value: unknown, fift?: string) {
    const refs = readPairs(
        value,
        cases.map((c) => c.input),
        fift
    )
    const examples = corpus()
    for (const [i, c] of cases.entries()) {
        requireEvidence(
            c.outcome.kind === 'halt' && c.input.case === examples[i]?.input.case,
            'Incomplete or misplaced getter ' + c.input.case
        )
        let result
        try {
            result = inspectPair(c, refs.runs[i], examples[i].acton)
        } catch (error) {
            throw new Failure(5, 'INCOMPLETE_EVIDENCE', c.input.case + ' ' + String(error))
        }
        if (result.firstDifference) throw new Difference(c, result.firstDifference)
    }
    return refs
}

export function checkLedger(ledger: ReturnType<typeof coverage>, stored: unknown) {
    requireEvidence(
        validCoverage(stored) && canonical(stored) === canonical(ledger),
        'Different getter coverage or static closure'
    )
}

// Derive coverage from both the static closure and the executed variants.
// The pinned JSON and the runner transcripts are cross-checks, never inputs
// to the stepper or the proof generator.
export function suite(sources?: string) {
    checkInventory(sources)
    const examples = corpus()
    const inputs = read(join(fixtures, 'programs.json'))
    requireEvidence(
        validPrograms(inputs) && canonical(inputs) === canonical(programs(examples)),
        'Different getter manifest or capture'
    )
    const cases = examples.map((x) => candidate(x.input, examples))
    const ledger = coverage(cases, sources)
    checkLedger(ledger, read(join(fixtures, 'coverage.json')))
    const groups = groupCoverage(read(coverageFile), requiredIds)
    compareRuns(cases, archive())
    const counts = {
        catalogue: 919,
        qualified: requiredIds.length,
        programs: cases.length,
        events: cases.reduce((n, c) => n + c.trace.events.length, 0),
        encodings: ledger.instructions
            .filter((row) => row.family !== 'implicit')
            .reduce((n, r) => n + r.forms.length, 0),
        sites: ledger.sites,
        selectors: ledger.selectors.length
    }
    return { cases, ledger, groups, counts }
}

export function getterInventory(sources?: string) {
    const { ledger, groups, counts } = suite(sources)
    const result = {
        schema: 'tvm.getter-inventory.v1',
        profile,
        status: 0,
        sources: sources ? 'rebuilt' : 'offline',
        ...counts,
        proof: 'not-run',
        acceptance: 'pending',
        comparison: 'matched',
        closureSha256: ledger.closureSha256,
        coverageSha256: identity(ledger),
        coverage: ledger,
        groups
    }
    requireEvidence(validInventory(result), 'Invalid getter inventory')
    return result
}

type Evidence = { proof: unknown; references: unknown; controls: unknown }

function expectedProof(cases: Candidate[], tools: Checkers) {
    const prepared = prepare(cases)
    const hashes = { checkerSha256: digest(tools.checker), coreCheckerSha256: digest(tools.core) }
    const proof = { ...prepared.statement, ...hashes, proof: 'checked', coreRecheck: 'checked' }
    return { prepared, proof, hashes }
}

export function readArtifacts(data: Evidence, cases: Candidate[], tools: Checkers, fift?: string) {
    const { proof } = expectedProof(cases, tools)
    requireEvidence(
        validProof(data.proof) && canonical(data.proof) === canonical(proof),
        'Different getter proof evidence'
    )
    const expected = controls(cases).report
    requireEvidence(
        validControls(data.controls) && canonical(data.controls) === canonical(expected),
        'Different negative getter controls'
    )
    const references = compareRuns(cases, data.references, fift)
    requireEvidence(references.origin === 'fresh', 'Qualification needs fresh getter captures')
    return { proof, references, controls: expected }
}

export function checkCases(cases: Candidate[], tools: Checkers) {
    const { prepared, proof, hashes } = expectedProof(cases, tools)
    requireEvidence(
        canonical(prepared.check(tools)) === canonical(hashes),
        'Different getter checker binaries'
    )
    requireEvidence(validProof(proof), 'Invalid getter proof index')
    return proof
}

type Input = { tools: Checkers; fift?: string } & ({ sources: string } | { saved: References })
export function qualify(input: Input) {
    const { tools, fift } = input
    const { cases } = suite('sources' in input ? input.sources : undefined)
    // Only the issuer needs the compilers, Acton, Lean and TON. The verifier
    // uses the identical admitted bytes and repeats every kernel check.
    if ('sources' in input) rebuild()
    const pairs =
        'saved' in input
            ? input.saved
            : capture(
                  cases.map((c) => c.input),
                  input.sources,
                  fift
              )
    const references = compareRuns(cases, pairs, fift)
    const proof = checkCases(cases, tools)
    const negatives = checkControls(cases, tools)
    const replay = parse(JSON.stringify({ proof, references, controls: negatives })) as Evidence
    return readArtifacts(replay, cases, tools, fift)
}

if (import.meta.main) {
    try {
        const [checker, core, sources, fift] = process.argv.slice(2)
        requireEvidence(checker && core && sources, 'Missing qualification inputs')
        console.log(JSON.stringify(qualify({ tools: { checker, core }, sources, fift: fift || undefined })))
    } catch (error) {
        const status = error instanceof CheckFailure || error instanceof Failure ? error.status : 5
        console.log(
            JSON.stringify({
                status,
                message: String(error),
                ...(error instanceof Difference
                    ? { input: error.input, prefix: error.prefix, firstDifference: error.firstDifference }
                    : {})
            })
        )
        process.exitCode = status
    }
}

import { Ajv2020 } from 'ajv/dist/2020.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CheckFailure } from '../consumer.ts'
import { canonical, digest, Failure, identity, model, parse, read, requireEvidence } from '../data.ts'
import { checkInventory } from '../inventory.ts'
import type { Checkers } from '../judgment.ts'
import { captureAll, type References } from '../reference-set.ts'
import { validProof } from './bundle.ts'
import { checkControls, controls, validPrograms } from './controls.ts'
import { coverage } from './coverage.ts'
import { corpus } from './corpus.ts'
import { ids } from './decode.ts'
import { candidate, contract, prepare } from './gate.ts'
import { archive, fixtures, inspectPair, readPairs } from './references.ts'
import { profile, type Candidate } from './types.ts'

export const requiredIds = [...ids].sort()
const validControls = new Ajv2020().compile(read<object>(join(model, 'schemas/cells-controls.schema.json')))

type Origin = { file: string; symbol: string; sha256: string }
type Link = { id: string; lean: Origin; ton: Origin; target: string }
const validOrigins = new Ajv2020().compile<Link[]>(
    read<object>(join(model, 'schemas/cells-origins.schema.json'))
)

export function checkOrigins(rows: unknown, sources?: string) {
    const expected = [...requiredIds, 'implicit-jmpref', 'implicit-ret'].sort()
    requireEvidence(
        validOrigins(rows) && canonical(rows.map((r) => r.id)) === canonical(expected),
        'Different cells provenance rows'
    )
    for (const { id, lean, ton, target } of rows) {
        const [, file, name] = target.split('.')
        const source = readFileSync(join(model, 'antt/src', file + '.antt'), 'utf8')
        requireEvidence(source.includes('pub ' + name + ' :'), 'Missing model declaration for ' + id)
        if (!sources) continue
        for (const [repo, origin] of [
            ['ton', ton],
            ['tvm-lean', lean]
        ] as const) {
            const path = join(sources, repo, origin.file)
            requireEvidence(
                digest(path) === origin.sha256 && readFileSync(path, 'utf8').includes(origin.symbol),
                'Different ' + repo + ' source for ' + id
            )
        }
    }
}

export function suite(sources?: string) {
    checkInventory(sources)
    checkOrigins(read(join(fixtures, 'origins.json')), sources)
    const inputs = read<unknown>(join(fixtures, 'programs.json'))
    requireEvidence(
        validPrograms(inputs) && canonical(inputs) === canonical(corpus()),
        'Different cells manifest or generator'
    )
    requireEvidence(
        contract.id === profile &&
            identity(Object.keys(contract.instructions).sort()) === identity(requiredIds),
        'Different cells instruction set'
    )
    const cases = inputs.map(candidate)
    const ledger = coverage(cases)
    requireEvidence(
        ledger.rows.length === 36 &&
            ledger.groups.length === 7 &&
            ['implicit-ret', 'implicit-jmpref'].every((id) =>
                ledger.implicit.some((e) => e.source === 'runtime' && e.id === id)
            ),
        'Incomplete cells instruction closure'
    )
    compareRuns(cases, archive())
    return { cases, ledger }
}

const validInventory = new Ajv2020()
    .addSchema(
        read<object>(join(model, 'schemas/cells-acceptance.schema.json')),
        'cells-acceptance.schema.json'
    )
    .compile(read<object>(join(model, 'schemas/cells-inventory.schema.json')))

// Reconstruct the coverage of the pinned corpus without a kernel verdict.
// The receipt, when issued, binds the same rows and the full closure.
export function cellInventory(sources?: string) {
    const { cases, ledger } = suite(sources)
    const result = {
        schema: 'tvm.cells-inventory.v1',
        profile,
        status: 0,
        sources: sources ? 'rebuilt' : 'offline',
        catalogue: 919,
        programs: cases.length,
        events: cases.reduce((n, c) => n + c.trace.events.length, 0),
        proof: 'not-run',
        acceptance: 'pending',
        comparison: 'matched',
        closureSha256: ledger.closureSha256,
        coverageSha256: identity(ledger),
        coverage: ledger.rows,
        groups: ledger.groups,
        implicit: ['implicit-ret', 'implicit-jmpref'].map((id) => ({
            id,
            sites: ledger.implicit.filter((e) => e.id === id && e.source === 'static').length,
            reached: ledger.implicit.filter((e) => e.id === id && e.source === 'runtime' && !e.exhausted)
                .length,
            exhausted: ledger.implicit.filter((e) => e.id === id && e.source === 'runtime' && e.exhausted)
                .length
        }))
    }
    requireEvidence(validInventory(result), 'Invalid cells inventory')
    return result
}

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
    for (const [i, c] of cases.entries()) {
        requireEvidence(c.outcome.kind === 'halt', 'Incomplete cell execution for ' + c.input.case)
        let result
        try {
            result = inspectPair(c, refs.runs[i])
        } catch (error) {
            throw new Failure(5, 'INCOMPLETE_EVIDENCE', c.input.case + ' ' + String(error))
        }
        if (result.firstDifference) throw new Difference(c, result.firstDifference)
    }
    return refs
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
        'Different cell proof evidence'
    )
    const expected = controls().report
    requireEvidence(
        validControls(data.controls) && canonical(data.controls) === canonical(expected),
        'Different negative controls'
    )
    const references = compareRuns(cases, data.references, fift)
    requireEvidence(references.origin === 'fresh', 'Qualification needs fresh runner records')
    return { proof, references, controls: expected }
}

export function checkCases(cases: Candidate[], tools: Checkers) {
    const { prepared, proof, hashes } = expectedProof(cases, tools)
    requireEvidence(
        canonical(prepared.check(tools)) === canonical(hashes),
        'Different cells checker binaries'
    )
    requireEvidence(validProof(proof), 'Invalid cells proof index')
    return proof
}

type Input = { tools: Checkers; fift?: string } & ({ sources: string } | { saved: References })
export function qualify(input: Input) {
    const { tools, fift } = input
    const { cases } = suite('sources' in input ? input.sources : undefined)
    const pairs =
        'saved' in input
            ? input.saved
            : captureAll(
                  cases.map((c) => c.input),
                  input.sources,
                  fift
              )
    const references = compareRuns(cases, pairs, fift)
    const proof = checkCases(cases, tools)
    const negatives = checkControls(tools)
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

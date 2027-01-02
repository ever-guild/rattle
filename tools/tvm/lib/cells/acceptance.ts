import { Ajv2020 } from 'ajv/dist/2020.js'
import { renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
    commands as coreCommands,
    measureCore,
    measureWorker,
    openReceipt,
    receiptFiles,
    receiptParent,
    verifyReceipt,
    withQualificationSlot,
    type Measurement
} from '../acceptance.ts'
import { closure, reviewedRevision } from '../closure.ts'
import { checkerTimeoutMs } from '../consumer.ts'
import { canonical, Failure, hash, identity, model, parse, read, requireEvidence } from '../data.ts'
import type { Checkers } from '../judgment.ts'
import { effectiveFiftSha256, referenceTimeoutMs } from '../sources.ts'
import { assumptions, limitations } from './gate.ts'
import { roots } from './obligations.ts'
import { qualify, readArtifacts, requiredIds, suite } from './qualification.ts'
import { profile } from './types.ts'

type Inputs = ReturnType<typeof closure>
type Artifacts = ReturnType<typeof readArtifacts>
type Suite = ReturnType<typeof suite>
const encode = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n')
const previous = 'cp0-arith-v1'

export const claims = [
    { id: 'T4-HEAP', dependsOn: [], roots: roots.filter((n) => /^tvm\.Cell(Heap|Labels|Data)\./.test(n)) },
    {
        id: 'T4-STEP',
        dependsOn: ['T4-HEAP'],
        roots: roots.filter((n) => /^tvm\.Cell(Step|State|Control)\./.test(n) || n.endsWith('.deterministic'))
    },
    {
        id: 'T4-RUN',
        dependsOn: ['T4-STEP'],
        roots: roots.filter((n) => n.startsWith('tvm.CellRun.') || n.endsWith('.instantiate'))
    },
    { id: 'T4-CASES', dependsOn: ['T4-RUN'], roots: ['TvmConsumer.CellBatch.checked'] }
]

function commands(fift: string) {
    const [, , ...shared] = coreCommands(fift)
    return [
        'node tools/tvm/cli.ts accept --profile cp0-cells-v1 --baseline-sha256 CORE_PIN --sources "$TVM_SOURCES" --fift-sha256 ' +
            fift +
            ' --json',
        'lake env lean --run tvm-model/reference/lean/Cells.lean BOC GAS FUEL [STACK...]',
        ...shared
    ]
}

function documents(artifacts: Artifacts) {
    return {
        proof: encode(artifacts.proof),
        references: encode(artifacts.references),
        controls: encode(artifacts.controls)
    }
}

export function manifest(
    revision: string,
    baselineSha256: string,
    inputs: Inputs,
    s: Suite,
    artifacts: Artifacts,
    measurement: Measurement
) {
    const { proof, references, controls } = documents(artifacts)
    const fiftSha256 = artifacts.references.binaries.fift
    const { ledger, cases } = s
    return {
        schema: 'tvm.acceptance.v1',
        profile,
        revision,
        baseline: { profile: previous, receiptSha256: baselineSha256 },
        fiftSha256,
        ...inputs.fields,
        ...inputs.indices(proof, references, controls),
        requiredIds,
        claims,
        closureSha256: ledger.closureSha256,
        coverageSha256: identity(ledger),
        coverage: ledger.rows,
        groups: ledger.groups.map((g) => ({
            id: g.id,
            count: g.count,
            covered: g.covered.length,
            missing: g.missing.length
        })),
        counts: {
            catalogue: 919,
            qualified: requiredIds.length,
            programs: cases.length,
            controls: artifacts.controls.controls.length,
            events: cases.reduce((n, c) => n + c.trace.events.length, 0)
        },
        assumptions,
        limitations,
        metrics: {
            commands: commands(fiftSha256),
            wallMs: measurement.wallMs,
            peakKiB: measurement.peakKiB,
            fuel: Math.max(...cases.map((c) => c.input.fuel)),
            maxSteps: Math.max(...cases.map((c) => c.trace.events.length)),
            checkerTimeoutMs,
            referenceTimeoutMs
        },
        status: 'accepted'
    }
}

const valid = new Ajv2020().compile<ReturnType<typeof manifest>>(
    read<object>(join(model, 'schemas/cells-acceptance.schema.json'))
)

// The previous receipt is a sibling, never an arbitrary path read from a
// transported manifest. Its external pin is bound into the wider receipt.
function baseline(parent: string, pin: string, tools: Checkers, fift: string) {
    const file = join(parent, previous, 'receipt.json')
    const verified = verifyReceipt(file, pin, tools, fift)
    return () => {
        openReceipt(file, pin, closure(tools), fift)
        return verified
    }
}

export function acceptCells(
    tools: Checkers,
    sources?: string,
    fift?: string,
    preflight = false,
    baselinePin?: string
) {
    const parent = receiptParent()
    return withQualificationSlot(
        parent,
        preflight,
        (slot, target) => {
            const revision = reviewedRevision(undefined, preflight)
            if (!sources) throw new Failure(5, 'MISSING_SOURCES', 'Set TVM_SOURCES or use --sources DIR')
            const inputs = closure(tools, assumptions)
            const qualifiedFift = effectiveFiftSha256(fift)
            let checkBaseline: (() => unknown) | undefined
            if (baselinePin) checkBaseline = baseline(parent, baselinePin, tools, qualifiedFift)
            else if (preflight) {
                // A branch cannot publish a core receipt yet. Re-run its entire
                // qualification without taking or replacing the core output slot.
                measureCore({ tools, sources, fift: qualifiedFift })
            } else
                throw new Failure(
                    5,
                    'MISSING_BASELINE',
                    'Provide --baseline-sha256 for the arithmetic receipt'
                )
            const { data, measurement } = measureWorker(
                { tools, sources, fift: qualifiedFift },
                'cells/qualification.ts'
            )
            const s = suite()
            const artifacts = readArtifacts(data, s.cases, tools, qualifiedFift)
            checkBaseline?.()
            requireEvidence(
                reviewedRevision(undefined, preflight) === revision &&
                    canonical(closure(tools, assumptions).fields) === canonical(inputs.fields),
                'Qualification inputs changed'
            )
            const counts = {
                catalogue: 919,
                qualified: requiredIds.length,
                programs: s.cases.length,
                controls: artifacts.controls.controls.length
            }
            const result = {
                status: 0,
                profile,
                revision,
                counts,
                fiftSha256: artifacts.references.binaries.fift,
                proof: 'checked',
                coreRecheck: 'checked',
                comparison: 'matched'
            }
            if (!target) return { ...result, acceptance: 'pending', preflight: true, measurement }
            requireEvidence(baselinePin, 'Missing core receipt')
            const record = manifest(revision, baselinePin, inputs, s, artifacts, measurement)
            requireEvidence(valid(record), 'Malformed cells acceptance contract')
            const bytes = encode(record)
            for (const [name, value] of Object.entries(documents(artifacts)))
                writeFileSync(join(slot, name + '.json'), value, { flag: 'wx' })
            writeFileSync(join(slot, 'receipt.json'), bytes, { flag: 'wx' })
            renameSync(slot, target)
            return {
                ...result,
                counts: record.counts,
                metrics: record.metrics,
                acceptance: 'accepted',
                receipt: join(target, 'receipt.json'),
                receiptSha256: hash(bytes)
            }
        },
        profile
    )
}

export function openCellsReceipt(receipt: string, pin: string, tools: Checkers, fift?: string) {
    const inputs = closure(tools, assumptions)
    const { raw, record, proof, references, controls } = receiptFiles(receipt, pin)
    requireEvidence(valid(record), 'Invalid cells receipt')
    requireEvidence(!fift || fift === record.fiftSha256, 'Different requested Fift binary')
    for (const [name, value] of Object.entries({
        ...inputs.fields,
        ...inputs.indices(proof, references, controls)
    }))
        requireEvidence(record[name as keyof typeof record] === value, 'Stale receipt field ' + name)
    const s = suite()
    const saved = readArtifacts(
        { proof: parse(proof), references: parse(references), controls: parse(controls) },
        s.cases,
        tools,
        record.fiftSha256
    )
    const expected = manifest(
        record.revision,
        record.baseline.receiptSha256,
        inputs,
        s,
        saved,
        record.metrics
    )
    requireEvidence(raw.equals(encode(expected)), 'Changed cell claims, coverage, dependencies or limits')
    return { record, saved }
}

export function verifyCellsReceipt(receipt: string, pin: string, tools: Checkers, fift?: string) {
    const { record, saved } = openCellsReceipt(receipt, pin, tools, fift)
    const head = reviewedRevision(record.revision)
    const confirmBaseline = baseline(
        dirname(dirname(receipt)),
        record.baseline.receiptSha256,
        tools,
        record.fiftSha256
    )
    const fresh = qualify({ tools, saved: saved.references, fift: record.fiftSha256 })
    requireEvidence(canonical(fresh) === canonical(saved), 'Cell proof or controls did not reproduce')
    const baselineVerification = confirmBaseline()
    requireEvidence(reviewedRevision(record.revision) === head, 'Checkout changed during verification')
    openCellsReceipt(receipt, pin, tools, fift)
    return {
        status: 0,
        profile,
        acceptance: 'accepted',
        verified: true,
        revision: record.revision,
        receiptSha256: pin,
        counts: record.counts,
        baseline: record.baseline,
        baselineVerification,
        proof: 'checked',
        coreRecheck: 'checked',
        comparison: 'matched'
    }
}

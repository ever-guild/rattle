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
import { canonical, Failure, hash, identity, parse, requireEvidence } from '../data.ts'
import type { Checkers } from '../judgment.ts'
import { effectiveFiftSha256, referenceTimeoutMs } from '../sources.ts'
import { assumptions, limitations } from './gate.ts'
import { roots } from './obligations.ts'
import { qualify, readArtifacts, requiredIds, suite } from './qualification.ts'
import { profile } from './types.ts'
import { schema } from './validate.ts'
import { buildTimeoutMs } from './build.ts'
import { getterTimeoutMs } from './capture.ts'
import { batchRoot } from './witness.ts'

type Inputs = ReturnType<typeof closure>
type Artifacts = ReturnType<typeof readArtifacts>
type Suite = ReturnType<typeof suite>
const encode = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n')
const previous = 'cp0-arith-v1'

export const claims = [
    {
        id: 'T5-STEP',
        dependsOn: [],
        roots: roots.filter(
            (n) =>
                /^tvm\.Getter(Step|State)\./.test(n) ||
                n.startsWith('TvmConsumer.GetterEffects.') ||
                n.endsWith('.correspondence') ||
                n.endsWith('.deterministic')
        )
    },
    {
        id: 'T5-RUN',
        dependsOn: ['T5-STEP'],
        roots: roots.filter(
            (n) => n.startsWith('tvm.GetterRun.') || n.endsWith('.replay') || n.endsWith('.instantiate')
        )
    },
    { id: 'T5-CASES', dependsOn: ['T5-RUN'], roots: [batchRoot] }
]

function commands(fift: string) {
    const [, , , ...shared] = coreCommands(fift)
    return [
        'node tools/tvm/cli.ts accept --profile cp0-getter-v1 --baseline-sha256 CORE_PIN --sources "$TVM_SOURCES" --fift-sha256 ' +
            fift +
            ' --json',
        'bash tools/tolk/research/evaa/reference/check.sh --capture NEW_DIRECTORY',
        'lake env lean --run tvm-model/reference/lean/Getters.lean INVOCATION CODE64 DATA64 ADDRESS64 BALANCE ARGUMENTS... METHOD',
        'fift -ILIB -s tvm-model/reference/fift/getters.fif INVOCATION CODE DATA ADDRESS BALANCE ARGUMENTS... METHOD',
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
        coverage: ledger,
        groups: s.groups.map((g) => ({
            id: g.id,
            count: g.count,
            covered: g.covered.length,
            missing: g.missing.length
        })),
        counts: { ...s.counts, controls: artifacts.controls.controls.length },
        assumptions,
        limitations,
        metrics: {
            commands: commands(fiftSha256),
            wallMs: measurement.wallMs,
            peakKiB: measurement.peakKiB,
            fuel: Math.max(...cases.map((c) => c.input.fuel)),
            maxSteps: Math.max(...cases.map((c) => c.trace.events.length)),
            checkerTimeoutMs,
            referenceTimeoutMs,
            getterTimeoutMs,
            buildTimeoutMs
        },
        status: 'accepted'
    }
}

const valid = new Ajv2020()
    .addSchema(schema('coverage'), 'getter-coverage.schema.json')
    .compile<ReturnType<typeof manifest>>(schema('acceptance'))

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

export function acceptGetter(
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
                'getter/qualification.ts'
            )
            const s = suite()
            const artifacts = readArtifacts(data, s.cases, tools, qualifiedFift)
            checkBaseline?.()
            requireEvidence(
                reviewedRevision(undefined, preflight) === revision &&
                    canonical(closure(tools, assumptions).fields) === canonical(inputs.fields),
                'Qualification inputs changed'
            )
            const counts = { ...s.counts, controls: artifacts.controls.controls.length }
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
            requireEvidence(valid(record), 'Malformed getter acceptance contract')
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

export function openGetterReceipt(receipt: string, pin: string, tools: Checkers, fift?: string) {
    const inputs = closure(tools, assumptions)
    const { raw, record, proof, references, controls } = receiptFiles(receipt, pin)
    requireEvidence(valid(record), 'Invalid getter receipt')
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
    requireEvidence(raw.equals(encode(expected)), 'Changed getter claims, coverage, dependencies or limits')
    return { record, saved }
}

export function verifyGetterReceipt(receipt: string, pin: string, tools: Checkers, fift?: string) {
    const { record, saved } = openGetterReceipt(receipt, pin, tools, fift)
    const head = reviewedRevision(record.revision)
    const confirmBaseline = baseline(
        dirname(dirname(receipt)),
        record.baseline.receiptSha256,
        tools,
        record.fiftSha256
    )
    const fresh = qualify({ tools, saved: saved.references, fift: record.fiftSha256 })
    requireEvidence(canonical(fresh) === canonical(saved), 'Getter proof or controls did not reproduce')
    const baselineVerification = confirmBaseline()
    requireEvidence(reviewedRevision(record.revision) === head, 'Checkout changed during verification')
    openGetterReceipt(receipt, pin, tools, fift)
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

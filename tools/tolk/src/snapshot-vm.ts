import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { digest, save } from './proof.ts'
import { parseUnique } from './json.ts'
import { ToolError } from './types.ts'
import { runActon } from './snapshot-acton.ts'
import { loadCase, local, snapshotCaseSchema, validateCases } from './snapshot-input.ts'
import { validateTransactions } from './snapshot-trace.ts'
import { buildProgram, mapTvm } from './tvm-mapping.ts'
import { orderedSteps, type Trace } from './tvm-steps.ts'
import { branchCoverage, compareGuards, guardSchema, site, type GuardModel } from './tvm-guards.ts'
import type { Snapshot } from './snapshot-types.ts'

type Manifest = Pick<Snapshot, 'emulator' | 'cases'> & {
    schema: 1
    profile: 'ton-trace-v1'
    limit: number
    paths?: GuardModel[]
    sources?: Record<string, string>
}
const valid = new Ajv2020().compile<Manifest>({
    type: 'object',
    additionalProperties: false,
    required: ['schema', 'profile', 'emulator', 'limit', 'cases'],
    properties: {
        schema: { const: 1 },
        profile: { const: 'ton-trace-v1' },
        limit: { type: 'integer', minimum: 1, maximum: 10000 },
        emulator: {
            type: 'object',
            additionalProperties: false,
            required: ['acton', 'clock', 'seed'],
            properties: {
                acton: { const: '1.2.1' },
                clock: { type: 'integer', minimum: 1, maximum: 4294967295 },
                seed: { type: 'string', pattern: '^(0|[1-9][0-9]{0,77})$' }
            }
        },
        cases: { type: 'array', minItems: 1, maxItems: 64, items: snapshotCaseSchema },
        sources: {
            type: 'object',
            propertyNames: { pattern: '^[a-f0-9]{64}$' },
            additionalProperties: { type: 'string', minLength: 1 }
        },
        paths: { type: 'array', minItems: 1, items: guardSchema }
    }
})
function manifest(path: string) {
    let input: unknown
    try {
        input = parseUnique(readFileSync(path, 'utf8'))
    } catch {
        throw new ToolError(2, 'TRACE_JSON', path)
    }
    if (!valid(input)) throw new ToolError(2, 'TRACE_PROFILE', JSON.stringify(valid.errors))
    validateCases(input)
    const paths = new Map<string, GuardModel>()
    for (const path of input.paths ?? []) {
        const key = path.case + ':' + path.message
        const c = input.cases.find((c) => c.id === path.case)
        if (
            !c ||
            !c.messages[path.message - 1] ||
            path.codeVersion !== c.account.code.hash ||
            paths.has(key) ||
            new Set(path.guards.map(site)).size !== path.guards.length ||
            new Set(path.guards.map((g) => g.id)).size !== path.guards.length
        )
            throw new ToolError(2, 'GUARD_PATH', key)
        paths.set(key, path)
    }
    for (const hash of Object.keys(input.sources ?? {}))
        if (!input.cases.some((c) => c.account.code.hash === hash))
            throw new ToolError(2, 'TRACE_SOURCE', hash)
    return { input, paths }
}

export function traceSnapshot(report: Record<string, any>, file: string, dir: string) {
    report.profile = 'ton-trace-v1'
    const project = process.cwd(),
        path = local(project, file),
        root = dirname(path)
    const { input, paths } = manifest(path)
    report.manifest = digest(path)
    report.coverage = Object.create(null)
    report.programs = Object.create(null)
    report.translation = 'not-verified'
    const records: { codeVersion: string; trace: Trace }[] = []
    let mismatch: string | undefined, incomplete: string | undefined
    const programs = new Map<string, ReturnType<typeof mapTvm>>()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    for (const spec of input.cases) {
        const c = loadCase(root, spec),
            codeVersion = c.code.hash().toString('hex')
        let program = programs.get(codeVersion)
        if (!program) {
            const build = buildProgram(root, c.code, input.sources?.[codeVersion])
            program = mapTvm(build, root)
            if (program.status === 'stale') throw new ToolError(5, 'STALE_SOURCE', codeVersion)
            programs.set(codeVersion, program)
            const artifact = join(dir, codeVersion + '.json')
            save(artifact, build)
            report.programs[codeVersion] = {
                ...program,
                artifact: relative(project, artifact),
                sha256: digest(artifact)
            }
        }
        const { steps, metadata, configSha256 } = runActon(c, input.emulator, true)
        const transactions = validateTransactions(c, steps, input.emulator, (tx, raw) => {
            const d = tx.description
            if (d.type !== 'generic' || d.computePhase.type !== 'vm')
                throw new ToolError(5, 'TRACE_UNAVAILABLE', raw.lt)
            return { exit: d.computePhase.exitCode, count: d.computePhase.vmSteps, log: raw.vmLog ?? '' }
        })
        report.coverageOrder.push(spec.id)
        const observations = transactions.map(({ pre, post, lt, hash, exit, count, log }, i) => {
            const trace = orderedSteps(log, {
                transaction: hash,
                codeVersion,
                instructions: program.instructions,
                limit: input.limit,
                expectedSteps: count,
                data: pre
            })
            records.push({ codeVersion, trace })
            const key = spec.id + ':' + (i + 1)
            const model = paths.get(key)
            if (
                model?.guards.some(
                    (g) =>
                        !program.instructions.some(
                            (ins) =>
                                ins.id === site(g) &&
                                /^(THROWIF(NOT)?(_SHORT)?|IF(ELSE|NOT)?)$/.test(ins.opcode)
                        )
                )
            )
                throw new ToolError(2, 'GUARD_INSTRUCTION', key)
            const comparison = model && compareGuards(model, trace, exit)
            if (!trace.complete || comparison?.status === 'unknown') incomplete ??= key
            if (comparison?.status === 'mismatch') mismatch ??= key
            return {
                message: i + 1,
                transaction: hash,
                lt,
                pre: pre.hash().toString('hex'),
                post: post.hash().toString('hex'),
                exit,
                vmSteps: count,
                trace,
                comparison
            }
        })
        report.coverage[spec.id] = { codeVersion, observations, configSha256, metadata }
    }
    report.branchCoverage = branchCoverage(records)
    if (mismatch) throw new ToolError(4, 'BRANCH_MISMATCH', mismatch)
    if (incomplete) throw new ToolError(5, 'TRACE_INCOMPLETE', incomplete)
    if (paths.size) report.traceCheck = 'matched'
}

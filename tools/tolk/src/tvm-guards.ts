import type { Trace } from './tvm-steps.ts'

export type DeclaredGuard = {
    id: string
    codeCellHash: string
    bitOffset: number
    branch: 'taken' | 'not-taken' | 'unreached'
}
export type GuardModel = {
    case: string
    message: number
    codeVersion: string
    exit: number
    guards: DeclaredGuard[]
}
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }
export const guardSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['case', 'message', 'codeVersion', 'exit', 'guards'],
    properties: {
        case: { type: 'string', minLength: 1 },
        message: { type: 'integer', minimum: 1, maximum: 256 },
        codeVersion: hash,
        exit: { type: 'integer', minimum: -2147483648, maximum: 2147483647 },
        guards: {
            type: 'array',
            minItems: 1,
            maxItems: 256,
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['id', 'codeCellHash', 'bitOffset', 'branch'],
                properties: {
                    id: { type: 'string', minLength: 1 },
                    codeCellHash: hash,
                    bitOffset: { type: 'integer', minimum: 0, maximum: 1023 },
                    branch: { enum: ['taken', 'not-taken', 'unreached'] }
                }
            }
        }
    }
}

export const site = (g: Pick<DeclaredGuard, 'codeCellHash' | 'bitOffset'>) =>
    g.codeCellHash + ':' + g.bitOffset

export function compareGuards(model: GuardModel, trace: Trace, exit: number) {
    const bySite = new Map(model.guards.map((g) => [site(g), g]))
    const observed = trace.steps.filter((step) => step.branch && bySite.has(site(step)))
    const decisions = observed.map((step) => {
        const condition = trace.steps[step.executionIndex - 1]
        const guard = bySite.get(site(step))!
        return {
            id: guard.id,
            site: site(step),
            branch: step.branch,
            executionIndex: step.executionIndex,
            opcode: step.opcode,
            operands: step.operands,
            previous: condition && { opcode: condition.opcode, operands: condition.operands }
        }
    })
    const indeterminate = trace.steps.some(
        (step) => step.instructionId && !step.branch && bySite.has(site(step))
    )
    const pending = model.guards.filter((g) => !observed.some((s) => site(s) === site(g)))
    const result = {
        decisions,
        exitMatches: model.exit === exit,
        unreached: trace.complete && !indeterminate ? pending.map((g) => g.id) : [],
        unknown: trace.complete && !indeterminate ? [] : pending.map((g) => g.id)
    }
    if (indeterminate) return { ...result, status: 'unknown', reason: 'Missing decision operand' }
    if (trace.prefixMissing || trace.steps.some((s) => s.codeVersion !== model.codeVersion))
        return { ...result, status: 'unknown', reason: 'Missing prefix or different code version' }
    const expected = model.guards.filter((g) => g.branch !== 'unreached')
    for (let i = 0; i < Math.max(expected.length, decisions.length); i++) {
        const actual = decisions[i],
            guard = expected[i]
        if (!actual && !trace.complete) return { ...result, status: 'unknown', reason: trace.stoppingPoint }
        if (!actual || !guard || actual.site !== site(guard) || actual.branch !== guard.branch)
            return {
                ...result,
                status: 'mismatch',
                firstDifference: { index: i, expected: guard ?? null, actual: actual ?? null }
            }
    }
    if (!trace.complete) return { ...result, status: 'unknown', reason: trace.stoppingPoint }
    return { ...result, status: result.exitMatches ? 'matched' : 'mismatch' }
}

export function branchCoverage(traces: { codeVersion: string; trace: Trace }[]) {
    const versions = new Map<
        string,
        { complete: number; incomplete: number; executions: number; branches: Map<string, number> }
    >()
    for (const { codeVersion, trace } of traces) {
        const row = versions.get(codeVersion) ?? {
            complete: 0,
            incomplete: 0,
            executions: 0,
            branches: new Map<string, number>()
        }
        versions.set(codeVersion, row)
        if (!trace.complete) {
            row.incomplete++
            continue
        }
        row.complete++
        for (const step of trace.steps) {
            if (!step.branch) continue
            row.executions++
            const key = site(step) + ':' + step.branch
            row.branches.set(key, (row.branches.get(key) ?? 0) + 1)
        }
    }
    return Object.fromEntries(
        [...versions].map(([version, { branches, ...counts }]) => [
            version,
            { ...counts, distinctBranches: branches.size, branches: Object.fromEntries(branches) }
        ])
    )
}

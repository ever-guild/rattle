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
    const declaredBySite = new Map<string, DeclaredGuard[]>()
    for (const guard of model.guards) {
        const key = site(guard)
        const occurrences = declaredBySite.get(key) ?? []
        occurrences.push(guard)
        declaredBySite.set(key, occurrences)
    }
    const selected = trace.steps.filter(
        (step) => (step.branch || step.instructionId) && declaredBySite.has(site(step))
    )
    const missing = selected.findIndex((step) => !step.branch)
    const observed = missing < 0 ? selected : selected.slice(0, missing)
    const decisions = observed.map((step) => {
        const condition = trace.steps[step.executionIndex - 1]
        const guard = declaredBySite.get(site(step))!.shift()
        return {
            id: guard?.id ?? null,
            site: site(step),
            branch: step.branch,
            executionIndex: step.executionIndex,
            opcode: step.opcode,
            operands: step.operands,
            previous: condition && { opcode: condition.opcode, operands: condition.operands }
        }
    })
    const reason = missing >= 0 ? 'Missing decision operand' : trace.stoppingPoint
    const complete = trace.complete && missing < 0
    const seen = new Set(decisions.map((d) => d.id))
    const pending = model.guards.filter((g) => !seen.has(g.id))
    const result = {
        decisions,
        exitMatches: model.exit === exit,
        unreached: complete ? pending.map((g) => g.id) : [],
        unknown: complete ? [] : pending.map((g) => g.id)
    }
    if (trace.prefixMissing || trace.steps.some((s) => s.codeVersion !== model.codeVersion))
        return { ...result, status: 'unknown', reason: 'Missing prefix or different code version' }
    const expected = model.guards.filter((g) => g.branch !== 'unreached')
    for (let i = 0; i < Math.max(expected.length, decisions.length); i++) {
        const actual = decisions[i],
            guard = expected[i]
        if (!actual && !complete) return { ...result, status: 'unknown', reason }
        if (!actual || !guard || actual.id !== guard.id || actual.branch !== guard.branch)
            return {
                ...result,
                status: 'mismatch',
                firstDifference: { index: i, expected: guard ?? null, actual: actual ?? null }
            }
    }
    if (!complete) return { ...result, status: 'unknown', reason }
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

import { join } from 'node:path'
import { checkProject, sources, stage } from '../consumer.ts'
import { Failure, identity, model, parse, read } from '../data.ts'
import { assumptions as coreAssumptions, type Checkers } from '../judgment.ts'
import { codeClosure } from './closure.ts'
import { decodeBoc } from './boc.ts'
import { execute, stop } from './machine.ts'
import { inspect, roots } from './obligations.ts'
import { projection } from './references.ts'
import { profile, type Candidate, type Request } from './types.ts'
import { validateRequest, validateOutcome, validateTrace } from './validate.ts'
import { instances } from './witness.ts'

export const contract = read<{ id: string; instructions: Record<string, string> }>(
    join(model, 'profiles', profile + '.json')
)
export const assumptions = [
    ...coreAssumptions,
    'ordinary level-zero cells and structural load identities',
    'TON core representation hashes for interchange only'
]
export const limitations = [
    '36 bounded CP0 instruction variants, global version 19',
    'One unindexed, CRC-free ordinary DAG with at most 64 physical cells',
    'Integer and null arguments, no final continuations, external calls or libraries',
    'Only c4/c5 data access and single saves on ordinary return frames',
    'Unsigned by-reference dictionaries at width 1 and singletons at width 256',
    'No gas exhaustion between creations in a dictionary update',
    'Fift observes projected hashes and no commit flag',
    'No getter, transaction, Tolk equivalence or full catalogue claim'
]
export const environment = read<object>(join(model, 'profiles/oracle60-v1.json'))

export function request(raw: Buffer | string) {
    try {
        return validateRequest(parse(raw))
    } catch (error) {
        if (error instanceof Failure) throw error
        throw new Failure(2, 'INVALID_REQUEST', String(error))
    }
}

export function isCells(raw: Buffer | string) {
    try {
        const data = parse(raw)
        return !!data && typeof data === 'object' && 'profile' in data && data.profile === profile
    } catch {
        return false
    }
}

export function candidate(input: Request): Candidate {
    validateRequest(input)
    const result = execute(input)
    const { trace, outcome } = result
    validateTrace(trace)
    validateOutcome(outcome)
    if (outcome.kind === 'unsupported') return result
    // Include unexecuted continuation bodies even if the run halts early.
    // Code that is not in this closure cannot be an admitted program.
    let stage: 'closure' | 'projection' = 'closure'
    try {
        codeClosure(decodeBoc(input.codeBocHex))
        stage = 'projection'
        if (outcome.kind === 'halt') projection(outcome)
        return result
    } catch (error) {
        if (!(error instanceof Failure && error.code === 'UNSUPPORTED_PROFILE')) throw error
        const stopped = stop(input, trace, stage, error.message)
        validateOutcome(stopped.outcome)
        return stopped
    }
}

const adapters = [
    'tools/tvm/cli.ts',
    'tools/tvm/lib/files.ts',
    'tools/tvm/lib/sources.ts',
    'tools/tvm/lib/judgment.ts',
    'tools/tvm/lib/reference-set.ts',
    'tvm-model/reference/lean/Cells.lean',
    'tvm-model/reference/fift/cells.ts',
    'tvm-model/profiles/' + profile + '.json',
    'tvm-model/profiles/oracle60-v1.json',
    ...[
        'boc',
        'bundle',
        'closure',
        'decode',
        'dictionary',
        'gate',
        'machine',
        'obligations',
        'references',
        'types',
        'validate',
        'witness'
    ].map((n) => 'tools/tvm/lib/cells/' + n + '.ts'),
    ...[
        'cells-request',
        'cells-types',
        'cells-trace',
        'cells-observation',
        'cells-stop',
        'cells-lean',
        'cells-proof',
        'cells-report',
        'references',
        'capture',
        'index',
        'run-index'
    ].map((n) => 'tvm-model/schemas/' + n + '.schema.json')
]

export function summary(c: Candidate) {
    return {
        case: c.input.case,
        requestSha256: identity(c.input),
        traceSha256: identity(c.trace),
        outcomeSha256: identity(c.outcome),
        closureSha256: identity(codeClosure(decodeBoc(c.input.codeBocHex))),
        steps: c.trace.events.length
    }
}

export function prepare(cases: Candidate[]) {
    const generated = instances(cases)
    const { files, hashes } = sources(adapters)
    const statement = {
        schema: 'tvm.cells-proof.v1',
        profile,
        cases: cases.map(summary),
        ...hashes,
        generatedSha256: identity(generated),
        roots
    }
    function check(tools: Checkers) {
        return stage(files, generated, (dir, audit) =>
            checkProject(
                dir,
                audit,
                tools.checker,
                tools.core,
                ['Cells', ...Object.keys(generated)],
                roots,
                (types, output) => inspect(types, output, cases)
            )
        )
    }
    return { statement, check }
}

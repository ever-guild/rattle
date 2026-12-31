import { checkProject, sources, stage } from '../consumer.ts'
import { identity } from '../data.ts'
import type { Checkers } from '../judgment.ts'
import { closure, linkTrace } from './closure.ts'
import { corpus, type Example } from './corpus.ts'
import { heap } from './heap.ts'
import { execute } from './machine.ts'
import { inspect, roots } from './obligations.ts'
import { contract, environment, validateProfile } from './profile.ts'
import { environment as environmentId, profile, type Candidate, type Request } from './types.ts'
import { validateRequest, validateRun } from './validate.ts'
import { instances } from './witness.ts'

export const assumptions = [
    'AnTT kernels and native nat',
    'reviewed std and native mounts',
    'checked wire literals and trace projection',
    'Acton 1.2.1 mounts the pinned EVAA code and storage',
    'evaa-getters-v1, global version 19, no libraries or host calls',
    'TON representation hashes for interchange only'
]
export const limitations = [
    'Twelve selected calls on the two recorded builds, no arbitrary contracts or state',
    '44 CP0 instruction IDs and 61 concrete words plus implicit return and quit',
    'Only the selected 19-bit dispatcher and unsigned 256-bit storage paths',
    'Read-only data with no observed access to c7, no action phase or messages',
    'Fift does not expose a commit flag, Acton supplies the public getter result and gas',
    'No equivalence claim about the compilers or the rest of the TVM catalogue'
]

export function candidate(input: Request, examples?: Example[]) {
    validateRequest(input, examples)
    validateProfile(contract, environment)
    const h = heap(input)
    const graph = closure(input, h)
    const c = execute(input, h)
    validateRun(c)
    linkTrace(c, graph)
    return c
}

const adapters = [
    'tools/tvm/cli.ts',
    'tools/tvm/lib/files.ts',
    'tools/tvm/lib/sources.ts',
    'tools/tvm/lib/judgment.ts',
    'tools/tvm/lib/profile-bundle.ts',
    'tools/tvm/lib/reference-set.ts',
    'tools/tvm/lib/references.ts',
    'tvm-model/reference/lean/Getters.lean',
    'tvm-model/reference/fift/getters.fif',
    'tvm-model/reference/fift/read.ts',
    'tvm-model/profiles/' + profile + '.json',
    'tvm-model/profiles/' + environmentId + '.json',
    ...[
        'acton',
        'boc',
        'bundle',
        'capture',
        'closure',
        'corpus',
        'decode',
        'gate',
        'heap',
        'machine',
        'obligations',
        'profile',
        'readback',
        'references',
        'types',
        'validate',
        'wire',
        'witness'
    ].map((n) => 'tools/tvm/lib/getter/' + n + '.ts'),
    ...[
        'getter-request',
        'getter-types',
        'getter-trace',
        'getter-observation',
        'getter-stop',
        'getter-lean',
        'getter-proof',
        'getter-report',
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
        closureSha256: identity(closure(c.input)),
        steps: c.trace.events.length
    }
}

export function prepare(cases: Candidate[]) {
    validateProfile(contract, environment)
    const examples = corpus()
    for (const c of cases) {
        validateRequest(c.input, examples)
        validateRun(c)
        linkTrace(c, closure(c.input))
    }
    const generated = instances(cases)
    const { files, hashes } = sources(adapters)
    const statement = {
        schema: 'tvm.getter-proof.v1',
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
                ['GetterEffects', 'Getters', ...Object.keys(generated)],
                roots,
                (types, output) => inspect(types, output, cases)
            )
        )
    }
    return { statement, check }
}

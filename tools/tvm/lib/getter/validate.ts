import { Ajv2020 } from 'ajv/dist/2020.js'
import { join } from 'node:path'
import { canonical, Failure, identity, model, parse, read, requireEvidence } from '../data.ts'
import { corpus, type Example } from './corpus.ts'
import { supported } from './decode.ts'
import { type Candidate, type Observation, type Request, type Stop, type Trace, profile } from './types.ts'

export const schema = (name: string) =>
    read<object>(join(model, 'schemas', 'getter-' + name + '.schema.json'))
const ajv = new Ajv2020().addSchema(schema('types'), 'getter-types.schema.json')
const validInput = ajv.compile<Request>(schema('request'))
const validTrace = ajv.compile<Trace>(schema('trace'))
const validObservation = ajv.compile<Observation>(schema('observation'))
const validStop = ajv.compile<Stop>(schema('stop'))

export function example(name: string, examples = corpus()): Example {
    const c = examples.find((x) => x.input.case === name)
    if (!c) throw new Failure(2, 'UNSUPPORTED_PROFILE', 'Unknown EVAA getter case ' + name)
    return c
}

// The only caller-controlled variation is the analysis fuel. Never admit
// an arbitrary program under an existing build or account name.
export function validateRequest(value: unknown, examples?: Example[]): Request {
    if (!validInput(value))
        throw new Failure(2, 'INVALID_REQUEST', 'Invalid getter request ' + ajv.errorsText(validInput.errors))
    const { input } = example(value.case, examples)
    for (const key of Object.keys(input) as (keyof Request)[]) {
        if (key !== 'fuel')
            supported(
                canonical(input[key]) === canonical(value[key]),
                'Unrecognized getter ' + key + ' for ' + value.case
            )
    }
    return value
}
export function request(raw: string | Buffer) {
    let value
    try {
        value = parse(raw)
    } catch (e) {
        throw new Failure(2, 'INVALID_REQUEST', String(e))
    }
    return validateRequest(value)
}
export function isGetter(raw: string | Buffer) {
    try {
        const data = parse(raw)
        return !!data && typeof data === 'object' && 'profile' in data && data.profile === profile
    } catch {
        return false
    }
}
export function validateTrace(value: unknown): asserts value is Trace {
    requireEvidence(validTrace(value), 'Invalid getter trace ' + ajv.errorsText(validTrace.errors))
}
export function validateOutcome(value: unknown): asserts value is Observation | Stop {
    requireEvidence(validObservation(value) || validStop(value), 'Invalid getter observation or stop')
}
export function validateRun({ input, trace, outcome }: Candidate) {
    validateTrace(trace)
    validateOutcome(outcome)
    requireEvidence(
        trace.requestSha256 === identity(input) &&
            trace.states.length === trace.events.length + 1 &&
            trace.events.length <= input.fuel,
        'Ill-bound getter trace'
    )
    if (outcome.kind === 'cutoff')
        requireEvidence(
            outcome.steps === input.fuel && trace.events.length === input.fuel,
            'Not an exhausted fuel prefix'
        )
}

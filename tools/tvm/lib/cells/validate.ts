import { Ajv2020 } from 'ajv/dist/2020.js'
import { join } from 'node:path'
import { Failure, model, read, requireEvidence } from '../data.ts'
import { fits } from '../profile.ts'
import { decodeBoc } from './boc.ts'
import type { Observation, Request, Stop, Trace } from './types.ts'

const ajv = new Ajv2020({ strict: true })
ajv.addSchema(read<object>(join(model, 'schemas/cells-types.schema.json')), 'cells-types.schema.json')
const compile = (name: string) => ajv.compile(read<object>(join(model, `schemas/cells-${name}.schema.json`)))
const requestSchema = compile('request')
const traceSchema = compile('trace')
const observationSchema = compile('observation')
const stopSchema = compile('stop')
const leanSchema = compile('lean')

const invalidRequest = (details: string): never => {
    throw new Failure(2, 'INVALID_REQUEST', details)
}

export function validateRequest(raw: unknown): Request {
    if (!requestSchema(raw)) invalidRequest(ajv.errorsText(requestSchema.errors))
    const request = raw as Request
    if (BigInt(request.gasLimit) > (1n << 63n) - 1n) invalidRequest('Gas exceeds the signed 64-bit limit')
    for (const [index, value] of request.stack.entries())
        if ('int' in value && !fits(BigInt(value.int)))
            invalidRequest(`Integer out of range at /stack/${index}`)
    decodeBoc(request.codeBocHex)
    return request
}

export function validateTrace(raw: unknown): Trace {
    requireEvidence(traceSchema(raw), ajv.errorsText(traceSchema.errors))
    requireEvidence((raw as Trace).schema === 'tvm.cells-trace.v1', 'Expected complete cell states')
    return raw as Trace
}

export function validateRecord(
    raw: Omit<Trace, 'schema'> & { schema: 'tvm.cells-trace-delta.v1'; prefixes: number[] }
) {
    requireEvidence(
        traceSchema(raw) && raw.prefixes.length === raw.states.length,
        'Invalid cell stack deltas'
    )
    return raw
}

export function validateOutcome(raw: unknown): Observation | Stop {
    requireEvidence(
        observationSchema(raw) || stopSchema(raw),
        'Invalid cells outcome: ' + ajv.errorsText(observationSchema.errors ?? stopSchema.errors)
    )
    return raw as Observation | Stop
}

export function validateLean(raw: unknown) {
    requireEvidence(leanSchema(raw), 'Invalid Lean cells output: ' + ajv.errorsText(leanSchema.errors))
    return raw
}

import { join, resolve } from 'node:path'
import { canonical, digest, identity, model, requireEvidence } from '../data.ts'
import { referenceTools, runReference } from '../sources.ts'
import type { Capture } from '../references.ts'
import type { References } from '../reference-set.ts'
import { addressBoc } from './corpus.ts'
import type { Request } from './types.ts'

const leanAdapter = join(model, 'reference/lean/Getters.lean')
const fiftAdapter = join(model, 'reference/fift/getters.fif')
export const getterTimeoutMs = 300000
export function adapterDigest() {
    return identity({ lean: digest(leanAdapter), fift: digest(fiftAdapter) })
}

export function invocation(origin: References['origin'], input: Request, fift: string) {
    return [origin, identity(input), fift].join('/')
}

function run(
    tools: ReturnType<typeof referenceTools>,
    input: Request,
    origin: References['origin']
): Capture {
    const tag = invocation(origin, input, tools.paths.fift)
    const cells = [input.codeBocHex, input.dataBocHex, addressBoc(input.address).toString('hex')]
    const args = [input.balance, ...input.args, String(input.methodId)]
    const lean = runReference(
        tools,
        tools.lake,
        [
            'env',
            'lean',
            '--run',
            leanAdapter,
            tag,
            ...cells.map((h) => Buffer.from(h, 'hex').toString('base64')),
            ...args
        ],
        getterTimeoutMs
    )
    const fift = runReference(tools, tools.fift, [
        '-I' + tools.lib,
        '-s',
        fiftAdapter,
        tag,
        ...cells,
        ...args
    ])
    return { inputSha256: identity(input), lean, fift }
}

export function capture(
    inputs: Request[],
    sources: string,
    fift?: string,
    validate?: (input: Request, r: Capture) => void,
    origin: References['origin'] = 'fresh'
): References {
    const dir = resolve(sources),
        tools = referenceTools(dir, fift),
        adapterSha256 = adapterDigest()
    const runs = inputs.map((x) => {
        const pair = run(tools, x, origin)
        validate?.(x, pair)
        return pair
    })
    requireEvidence(
        adapterDigest() === adapterSha256 &&
            canonical(referenceTools(dir, fift).paths) === canonical(tools.paths),
        'Getter reference tools changed during capture'
    )
    return { schema: 'tvm.references.v1', origin, binaries: tools.paths, adapterSha256, runs }
}

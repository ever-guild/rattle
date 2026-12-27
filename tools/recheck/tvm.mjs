import { throws } from 'node:assert/strict'
import { batch, checkBatchType } from '../tvm/lib/batch.ts'
import { parse } from '../tvm/lib/data.ts'
import { programs } from '../tvm/lib/mixed.ts'
import { instance } from '../tvm/lib/p02.ts'
import { literal, checkLiterals } from '../tvm/lib/p01.ts'
import { request } from '../tvm/lib/profile.ts'
import { requireCheck, sha256 } from './read.mjs'

// The request carries the two operands. Checking only the sum would also accept 21 + 21.
const reviewed = 'b5ee9c7201010101000700000a80148016a0'

export function add42(raw) {
    const { input } = request(raw)
    requireCheck(input.case === 'add42' && input.codeBocHex === reviewed, 'Expected the reviewed add42 program')
    const bytes = Buffer.from(input.codeBocHex, 'hex')
    const code = bytes.subarray(13)
    const source = literal(bytes, code, code.length)
    checkLiterals(source, reviewed)

    const other = Buffer.from('80158015a0', 'hex')
    const changed = literal(Buffer.concat([bytes.subarray(0, 13), other]), other, other.length)
    throws(() => checkLiterals(changed, reviewed), { code: 'INCOMPLETE_EVIDENCE', message: 'Literal bytes differ from the request' })

    return {
        source,
        evidence: {
            requestSha256: sha256(raw),
            codeBocHex: input.codeBocHex,
            payloadHex: code.toString('hex'),
            rejectedPayloadHex: other.toString('hex')
        }
    }
}

const vectorsSha256 = '72c27fb53859fbd7eb5607c5dca4117698f0dc801f4549e4b51e21f1e52fa621'

// The batch includes a listing and a concrete trace for every input.
// The separate add42 claim also fixes the operands of the published example.
export function cp0(raw, vectors, mixed) {
    const example = add42(raw)
    const { generated } = instance(raw)
    requireCheck(generated.Literal === example.source, 'Different add42 literal in the decoder')
    requireCheck(sha256(vectors) === vectorsSha256, 'Different TVM vectors')
    const fixed = parse(vectors).map(vector => vector.request)
    const cases = [...fixed, ...programs(mixed)]
    requireCheck(fixed.length === 24 && cases.length === 280, 'Incomplete CP0 corpus')
    const files = { ...generated, ...batch(cases) }
    const names = ['Literal', 'Listing', 'Batch']
    for (const [i] of cases.entries()) names.push('Literal' + i, 'Listing' + i, 'Trial' + i)
    requireCheck(names.length === Object.keys(files).length && names.every(name => Object.hasOwn(files, name)),
        'Missing or unexpected CP0 proof file')
    return {
        files,
        sources: ['Lib', 'P01', 'Boundaries', 'P02', 'DecodeBoundaries', ...names].map(name => 'src/' + name + '.antt'),
        evidence: { ...example.evidence, vectorsSha256, mixedSha256: sha256(mixed), cases: cases.length },
        check(roots) {
            const name = 'TvmConsumer.Batch.checked'
            const statement = roots.find(root => root.name === name)?.text
            const prefix = JSON.stringify(name) + ' : '
            requireCheck(statement?.startsWith(prefix), 'Missing the CP0 batch statement')
            checkBatchType(statement.slice(prefix.length), cases)
        }
    }
}

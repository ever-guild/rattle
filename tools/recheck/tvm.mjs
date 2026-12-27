import { throws } from 'node:assert/strict'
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

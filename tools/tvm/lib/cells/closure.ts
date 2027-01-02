import { Failure } from '../data.ts'
import { decode, type Op } from './decode.ts'
import type { Cell } from './boc.ts'

export type CodeSite = {
    cell: number
    bit: number
    ref: number
    id: Op
    args: number[]
    targets: number[]
}

export type CodeClosure = { ids: Op[]; sites: CodeSite[] }

const unsupportedAt = (cell: number, bit: number, ref: number, reason: string): never => {
    throw new Failure(2, 'UNSUPPORTED_PROFILE', `cell ${cell} bit ${bit} ref ${ref}: ${reason}`)
}
const invalid = (reason: string): never => {
    throw new Failure(2, 'INVALID_REQUEST', reason)
}

/**
 * Collect the syntactic CP0 closure rooted at physical cell zero. Scanning continues after
 * RET/RETALT/THROW_SHORT so unconditionally unreachable encoded tails remain in the static
 * catalogue. Only PUSHREFCONT and the end-of-slice implicit JMPREF create code edges; PUSHREF
 * and PUSHREFSLICE references are data.
 */
export function codeClosure(rows: Cell[]): CodeClosure {
    if (!Array.isArray(rows) || rows.length === 0)
        invalid('code closure requires a nonempty physical cell table')
    rows.forEach((row, cell) => {
        if (!row || typeof row.bits !== 'string' || !/^[01]{0,1023}$/.test(row.bits))
            invalid(`cell ${cell} has invalid bits`)
        if (
            !Array.isArray(row.refs) ||
            row.refs.length > 4 ||
            row.refs.some(
                (target) => !Number.isSafeInteger(target) || target <= cell || target >= rows.length
            )
        )
            invalid(`cell ${cell} refs are not valid forward physical indices`)
    })

    const sites: CodeSite[] = []
    const visited = new Set<number>()
    const visit = (cellIndex: number): void => {
        if (visited.has(cellIndex)) return
        visited.add(cellIndex)
        const row = rows[cellIndex]!
        let bit = 0
        let ref = 0
        while (true) {
            let instruction
            try {
                instruction = decode(row, bit, ref)
            } catch (error) {
                if (error instanceof Failure && error.code === 'UNSUPPORTED_PROFILE')
                    unsupportedAt(cellIndex, bit, ref, error.message)
                throw error
            }

            const targets =
                instruction.id === 'PUSHREFCONT' || instruction.id === 'implicit-jmpref'
                    ? instruction.refs
                    : []
            sites.push({ cell: cellIndex, bit, ref, id: instruction.id, args: instruction.args, targets })

            for (const target of targets) {
                if (target >= rows.length)
                    unsupportedAt(
                        cellIndex,
                        bit,
                        ref,
                        `code reference ${target} is outside the physical cell table`
                    )
                if (target <= cellIndex)
                    unsupportedAt(
                        cellIndex,
                        bit,
                        ref,
                        `code reference ${target} is not forward in the physical BoC`
                    )
                visit(target)
            }

            if (instruction.id === 'implicit-jmpref' || instruction.id === 'implicit-ret') break
            bit += instruction.bits.length
            if (
                instruction.id === 'PUSHREF' ||
                instruction.id === 'PUSHREFSLICE' ||
                instruction.id === 'PUSHREFCONT'
            )
                ref += instruction.refs.length
        }
    }

    visit(0)
    sites.sort((left, right) => left.cell - right.cell || left.bit - right.bit || left.ref - right.ref)
    const instructionIds = [...new Set(sites.map(({ id }) => id))].sort((left, right) =>
        left < right ? -1 : left > right ? 1 : 0
    )
    return { ids: instructionIds, sites }
}

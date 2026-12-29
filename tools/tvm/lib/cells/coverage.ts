import { canonical, hash, identity, read, requireEvidence } from '../data.ts'
import { coverageFile } from '../inventory.ts'
import { groupCoverage } from '../groups.ts'
import { codeClosure, type CodeClosure, type CodeSite } from './closure.ts'
import { decodeBoc } from './boc.ts'
import { decode, ids as cellIds, type Op } from './decode.ts'
import { importCells } from './machine.ts'
import type { Candidate } from './types.ts'

type LedgerRow = {
    id: string
    family: string
    prefix: number
    checkLen: number
    skipLen: number
}

type EvidenceRow = {
    id: string
    family: string
    sites: number
    positive: string[]
    exceptions: string[]
    exhausted: string[]
}

type ImplicitStep = {
    case: string
    source: 'static' | 'runtime'
    id: 'implicit-jmpref' | 'implicit-ret'
    cell?: number
    bit?: number
    ref?: number
    event?: number
    exhausted?: boolean
    path: string
}

const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0)
const pointer = (value: string) => value.replaceAll('~', '~0').replaceAll('/', '~1')
const location = (caseId: string, path: string) => `/cases/${pointer(caseId)}${path}`
const isImplicit = (id: Op): id is ImplicitStep['id'] => id === 'implicit-jmpref' || id === 'implicit-ret'

function ledger() {
    const rows = read<LedgerRow[]>(coverageFile)
    const byId = new Map(rows.map((row) => [row.id, row]))
    requireEvidence(cellIds.length === 36 && cellIds.every((id) => byId.has(id)), 'T4 mandatory IDs /ledger')
    return { rows, byId }
}

function prefixBits(row: LedgerRow) {
    // The catalogue stores the ed4/ed5/eda 12-bit register opcode left aligned
    // in the 16-bit field; the other 12-bit opcodes are stored unshifted.
    const value = row.prefix >= 2 ** row.checkLen ? row.prefix >>> (16 - row.checkLen) : row.prefix
    return value.toString(2).padStart(row.checkLen, '0')
}

function checkEncoding(id: string, bits: string, row: LedgerRow, path: string) {
    requireEvidence(bits.length === row.skipLen, `${path}/bits width for ${id}`)
    requireEvidence(bits.slice(0, row.checkLen) === prefixBits(row), `${path}/bits prefix for ${id}`)
}

function siteKey(cell: number, bit: number, ref: number) {
    return `${cell}:${bit}:${ref}`
}

function checkCandidate(candidate: Candidate, byId: Map<string, LedgerRow>) {
    const { input, trace } = candidate
    const caseId = input.case
    const path = location(caseId, '')
    requireEvidence(typeof caseId === 'string' && caseId.length > 0, `${path}/input/case`)
    requireEvidence(trace.requestSha256 === identity(input), `${path}/trace/requestSha256`)
    requireEvidence(trace.events.length + 1 === trace.states.length, `${path}/trace/states`)

    const cells = decodeBoc(input.codeBocHex)
    const closure = codeClosure(cells)
    const imported = importCells(cells)
    requireEvidence(
        canonical(trace.cells.slice(0, imported.cells.length)) === canonical(imported.cells),
        `${path}/trace/cells`
    )

    const staticSites = new Map<string, CodeSite>()
    const counts = new Map<string, number>()
    const implicit: ImplicitStep[] = []
    for (const [siteIndex, site] of closure.sites.entries()) {
        const sitePath = `${path}/input/codeBocHex cell ${site.cell} bit ${site.bit} ref ${site.ref} (closure site ${siteIndex})`
        const bits = cells[site.cell]!.bits.slice(site.bit, site.bit + (byId.get(site.id)?.skipLen ?? 0))
        const key = siteKey(imported.ids[site.cell]!, site.bit, site.ref)
        const prior = staticSites.get(key)
        requireEvidence(
            !prior ||
                (prior.id === site.id &&
                    canonical(prior.args) === canonical(site.args) &&
                    canonical(prior.targets.map((target) => imported.ids[target])) ===
                        canonical(site.targets.map((target) => imported.ids[target]))),
            `${sitePath} aliases a different site`
        )
        staticSites.set(key, site)
        if (isImplicit(site.id)) {
            requireEvidence(bits === '', `${sitePath}/bits`)
            implicit.push({
                case: caseId,
                source: 'static',
                id: site.id,
                cell: site.cell,
                bit: site.bit,
                ref: site.ref,
                path: sitePath
            })
        } else {
            const row = byId.get(site.id)
            requireEvidence(row, `${sitePath}/id unknown catalogue ID ${site.id}`)
            checkEncoding(site.id, bits, row, sitePath)
            counts.set(site.id, (counts.get(site.id) ?? 0) + 1)
        }
    }

    const positive = new Map<string, Set<string>>()
    const exceptions = new Map<string, Set<string>>()
    const exhausted = new Map<string, Set<string>>()
    for (const [eventIndex, event] of trace.events.entries()) {
        const eventPath = `${path}/trace/events/${eventIndex}`
        requireEvidence(
            event.index === eventIndex && event.before === eventIndex && event.after === eventIndex + 1,
            `${eventPath}/index`
        )
        const pcState = trace.states[event.before]
        if (event.instruction === null) {
            requireEvidence(
                event.kind === 'halt' && pcState && !('code' in pcState.cc),
                `${eventPath}/instruction`
            )
            continue
        }
        requireEvidence(pcState && 'code' in pcState.cc, `${eventPath}/instruction`)
        const pc = pcState.cc.code
        const machineCells = trace.cells[pc.cell]
        requireEvidence(machineCells, `${path}/trace/states/${event.before}/cc/code/cell`)
        let expected: ReturnType<typeof decode>
        try {
            expected = decode(machineCells, pc.bit, pc.ref)
        } catch (error) {
            requireEvidence(false, `${eventPath}/instruction decode`)
            throw error
        }
        requireEvidence(
            canonical(event.instruction) === canonical(expected),
            `${eventPath}/instruction differs from code at cell ${pc.cell} bit ${pc.bit} ref ${pc.ref}`
        )

        const id = event.instruction.id
        const after = trace.states[event.after]
        if (event.kind === 'exhaustion') {
            requireEvidence(
                after &&
                    'halted' in after.cc &&
                    after.cc.halted === -14 &&
                    eventIndex === trace.events.length - 1 &&
                    BigInt(after.paid) > BigInt(input.gasLimit) &&
                    event.gasBefore === String(BigInt(input.gasLimit) - BigInt(pcState.paid)) &&
                    event.gasAfter === String(BigInt(input.gasLimit) - BigInt(after.paid)) &&
                    event.charge === String(BigInt(after.paid) - BigInt(pcState.paid)) &&
                    canonical(after.stack) === canonical([{ int: after.paid }]) &&
                    candidate.outcome.kind === 'halt' &&
                    candidate.outcome.exitCode === -14 &&
                    candidate.outcome.vmRaw === 13 &&
                    candidate.outcome.gasConsumed === after.paid &&
                    candidate.outcome.gasRemaining === event.gasAfter,
                `${eventPath}/exhaustion`
            )
        } else {
            requireEvidence(after && !('halted' in after.cc), `${eventPath}/halted transition`)
            requireEvidence(
                (event.kind === 'exception') === (event.exception !== null),
                `${eventPath}/exception`
            )
        }
        if (isImplicit(id)) {
            requireEvidence(event.instruction.bits === '', `${eventPath}/instruction/bits`)
            requireEvidence(
                event.kind === id || event.kind === 'exception' || event.kind === 'exhaustion',
                `${eventPath}/kind`
            )
            requireEvidence(
                staticSites.get(siteKey(pc.cell, pc.bit, pc.ref))?.id === id,
                `${eventPath}/instruction has no matching static implicit site at cell ${pc.cell} bit ${pc.bit} ref ${pc.ref}`
            )
            implicit.push({
                case: caseId,
                source: 'runtime',
                exhausted: event.kind === 'exhaustion',
                id,
                cell: pc.cell,
                bit: pc.bit,
                ref: pc.ref,
                event: eventIndex,
                path: eventPath
            })
            continue
        }

        const row = byId.get(id)
        requireEvidence(row, `${eventPath}/instruction/id unknown catalogue ID ${id}`)
        checkEncoding(id, event.instruction.bits, row, `${eventPath}/instruction`)
        requireEvidence(
            staticSites.get(siteKey(pc.cell, pc.bit, pc.ref))?.id === id,
            `${eventPath}/instruction has no matching static code site at cell ${pc.cell} bit ${pc.bit} ref ${pc.ref}`
        )
        requireEvidence(
            event.kind === 'instruction' || event.kind === 'exception' || event.kind === 'exhaustion',
            `${eventPath}/kind`
        )
        if (event.kind === 'exhaustion') {
            const cases = exhausted.get(id) ?? new Set<string>()
            cases.add(caseId)
            exhausted.set(id, cases)
        }
        if (event.kind === 'instruction' || (id === 'THROW_SHORT' && event.kind === 'exception')) {
            const cases = positive.get(id) ?? new Set<string>()
            cases.add(caseId)
            positive.set(id, cases)
        }
        if (event.exception !== null) {
            const cases = exceptions.get(id) ?? new Set<string>()
            cases.add(caseId)
            exceptions.set(id, cases)
        }
    }

    return { closure, counts, positive, exceptions, exhausted, implicit }
}

/** Build the bounded T4 closure and reached-step coverage overlay for cell candidates. */
export function coverage(cases: Candidate[]) {
    const { rows: ledgerRows, byId } = ledger()
    requireEvidence(Array.isArray(cases) && cases.length > 0, 'T4 cases /')
    const caseIds = cases.map((candidate) => candidate.input.case)
    requireEvidence(new Set(caseIds).size === caseIds.length, 'T4 cases duplicate /input/case')

    const accum = new Map<
        string,
        {
            sites: number
            positive: Set<string>
            exceptions: Set<string>
            exhausted: Set<string>
        }
    >(
        cellIds.map((id) => [
            id,
            { sites: 0, positive: new Set(), exceptions: new Set(), exhausted: new Set() }
        ])
    )
    const closures: { case: string; bocSha256: string; closure: CodeClosure }[] = []
    const implicit: ImplicitStep[] = []

    for (const candidate of cases) {
        const checked = checkCandidate(candidate, byId)
        closures.push({
            case: candidate.input.case,
            bocSha256: hash(Buffer.from(candidate.input.codeBocHex, 'hex')),
            closure: checked.closure
        })
        implicit.push(...checked.implicit)
        for (const id of cellIds) {
            const row = accum.get(id)!
            row.sites += checked.counts.get(id) ?? 0
            for (const caseId of checked.positive.get(id) ?? []) row.positive.add(caseId)
            for (const caseId of checked.exceptions.get(id) ?? []) row.exceptions.add(caseId)
            for (const caseId of checked.exhausted.get(id) ?? []) row.exhausted.add(caseId)
        }
    }

    const result: EvidenceRow[] = cellIds.toSorted(compare).map((id) => {
        const acc = accum.get(id)!
        requireEvidence(acc.sites > 0, `T4 mandatory static site missing /coverage/${id}/sites`)
        const positive = [...acc.positive].sort(compare)
        requireEvidence(
            positive.length > 0,
            `T4 mandatory successful runtime event missing /coverage/${id}/positive`
        )
        return {
            id,
            family: byId.get(id)!.family,
            sites: acc.sites,
            positive,
            exceptions: [...acc.exceptions].sort(compare),
            exhausted: [...acc.exhausted].sort(compare)
        }
    })

    closures.sort((a, b) => compare(a.case, b.case))
    implicit.sort(
        (a, b) =>
            compare(a.case, b.case) ||
            compare(a.source, b.source) ||
            (a.cell ?? -1) - (b.cell ?? -1) ||
            (a.bit ?? -1) - (b.bit ?? -1) ||
            (a.ref ?? -1) - (b.ref ?? -1) ||
            (a.event ?? -1) - (b.event ?? -1) ||
            compare(a.id, b.id)
    )

    return {
        rows: result,
        groups: groupCoverage(
            ledgerRows,
            result.map((row) => row.id)
        ),
        implicit,
        closureSha256: identity(closures)
    }
}

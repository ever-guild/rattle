import { hash, requireEvidence } from './data.ts'
import { lock } from './sources.ts'

export type CatalogueGroup = {
    id: string
    families: readonly string[]
    count: number
}

// Keep this family mapping aligned with the seven completion rows in TVM
// specification section 11. Membership itself is always taken from the ledger.
export const catalogueGroups: readonly CatalogueGroup[] = [
    { id: 'arithmetic-stack-tuple', families: ['arithmetic', 'stack', 'tuple'], count: 330 },
    { id: 'cell-dictionary', families: ['cell', 'dictionary'], count: 342 },
    {
        id: 'continuation-exception-codepage',
        families: ['continuation', 'exception', 'codepage'],
        count: 118
    },
    { id: 'config-globals-basic_gas-prng', families: ['config', 'globals', 'basic_gas', 'prng'], count: 54 },
    { id: 'address-message', families: ['address', 'message'], count: 13 },
    { id: 'crypto', families: ['crypto'], count: 50 },
    { id: 'debug-misc', families: ['debug', 'misc'], count: 12 }
]

export type GroupCoverage = {
    id: string
    count: number
    covered: string[]
    missing: string[]
}

export type GroupRow = { id: string; family: string; prefix: number; checkLen: number; skipLen: number }

export function fingerprint(rows: GroupRow[]) {
    return hash(rows.map((r) => [r.id, r.family, r.prefix, r.checkLen, r.skipLen].join('\t') + '\n').join(''))
}

/** Validate the pinned 919-row catalogue and return family-derived group members. */
export function catalogueGroupMembers(rows: GroupRow[]) {
    requireEvidence(rows.length === 919, 'Catalogue group row count')
    requireEvidence(new Set(rows.map((row) => row.id)).size === 919, 'Duplicate catalogue group ID')
    requireEvidence(fingerprint(rows) === lock.inventorySha256, 'Catalogue group IDs or membership')

    const assigned = new Set<string>()
    for (const group of catalogueGroups) {
        const families = new Set(group.families)
        for (const family of families) {
            requireEvidence(Object.hasOwn(lock.families, family), 'Unknown group family ' + family)
            requireEvidence(!assigned.has(family), 'Overlapping catalogue group family ' + family)
            assigned.add(family)
        }
        const members = rows.filter((row) => families.has(row.family))
        requireEvidence(members.length === group.count, 'Catalogue group count ' + group.id)
    }
    requireEvidence(
        assigned.size === Object.keys(lock.families).length &&
            [...assigned].every((family) => Object.hasOwn(lock.families, family)) &&
            catalogueGroups.reduce((count, group) => count + group.count, 0) === 919,
        'Catalogue group partition'
    )
    for (const [family, count] of Object.entries(lock.families))
        requireEvidence(
            rows.filter((row) => row.family === family).length === count,
            'Catalogue family ' + family
        )

    return new Map(
        catalogueGroups.map((group) => [
            group.id,
            rows.filter((row) => group.families.includes(row.family)).map((row) => row.id)
        ])
    )
}

/** Return the covered and missing full IDs for each group from a distinct qualification set. */
export function groupCoverage(rows: GroupRow[], qualifiedIds: readonly string[]): GroupCoverage[] {
    const members = catalogueGroupMembers(rows)
    requireEvidence(new Set(qualifiedIds).size === qualifiedIds.length, 'Duplicate qualified instruction ID')
    const known = new Set([...members.values()].flat())
    for (const id of qualifiedIds) requireEvidence(known.has(id), 'Unknown qualified instruction ID ' + id)
    const qualified = new Set(qualifiedIds)
    return catalogueGroups.map((group) => {
        const ids = members.get(group.id)!
        const covered = ids.filter((id) => qualified.has(id))
        return { id: group.id, count: group.count, covered, missing: ids.filter((id) => !qualified.has(id)) }
    })
}

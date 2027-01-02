import assert from 'node:assert/strict'
import { test } from 'node:test'
import { read } from '../lib/data.ts'
import { catalogueGroups, groupCoverage } from '../lib/groups.ts'
import { checkInventory, coverageFile } from '../lib/inventory.ts'

const rows = read<Parameters<typeof groupCoverage>[0]>(coverageFile)

test('seven disjoint catalogue groups partition all 919 pinned IDs', () => {
    const groups = groupCoverage(rows, [])
    assert.deepEqual(
        groups.map(({ id, count, covered, missing }) => [id, count, covered.length, missing.length]),
        [
            ['arithmetic-stack-tuple', 330, 0, 330],
            ['cell-dictionary', 342, 0, 342],
            ['continuation-exception-codepage', 118, 0, 118],
            ['config-globals-basic_gas-prng', 54, 0, 54],
            ['address-message', 13, 0, 13],
            ['crypto', 50, 0, 50],
            ['debug-misc', 12, 0, 12]
        ]
    )
    assert.equal(
        groups.reduce((sum, group) => sum + group.count, 0),
        919
    )
    assert.equal(new Set(groups.flatMap((group) => group.missing)).size, 919)
    assert.equal(catalogueGroups.length, 7)
})

test('per-group difference query returns full covered and missing ID lists', () => {
    const qualified = rows.filter((_, index) => index % 17 === 0).map((row) => row.id)
    const result = groupCoverage(rows, qualified)
    const covered = result.flatMap((group) => group.covered)
    const missing = result.flatMap((group) => group.missing)
    assert.deepEqual(new Set(covered), new Set(qualified))
    assert.equal(covered.length + missing.length, 919)
    for (const group of result) {
        assert.equal(group.covered.length + group.missing.length, group.count)
        assert.ok(group.covered.every((id) => !group.missing.includes(id)))
    }
})

test('inventory reports only the currently verified rows in each group', () => {
    const report = checkInventory()
    assert.equal(
        report.groups.reduce((sum, group) => sum + group.covered, 0),
        12
    )
    assert.equal(
        report.groups.reduce((sum, group) => sum + group.missing, 0),
        907
    )
    assert.ok(report.groups.every((group) => group.covered + group.missing === group.count))
})

test('rejects duplicate, unknown, swapped and invalid catalogue membership', () => {
    assert.throws(() => groupCoverage(rows, [rows[0].id, rows[0].id]), /Duplicate qualified instruction ID/)
    assert.throws(() => groupCoverage(rows, ['NOT_AN_INSTRUCTION']), /Unknown qualified instruction ID/)
    const swapped = structuredClone(rows)
    ;[swapped[0].id, swapped[1].id] = [swapped[1].id, swapped[0].id]
    assert.throws(() => groupCoverage(swapped, []), /Catalogue group IDs or membership/)
    const wrongFamily = structuredClone(rows)
    wrongFamily[0].family = 'crypto'
    assert.throws(() => groupCoverage(wrongFamily, []), /Catalogue group IDs or membership/)
    const wrongRows = rows.slice(1)
    assert.throws(() => groupCoverage(wrongRows, []), /Catalogue group row count/)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { root, identity } from '../lib/data.ts'
import { decodeBoc, encodeBoc } from '../lib/cells/boc.ts'
import { codeClosure } from '../lib/cells/closure.ts'
import { coverage } from '../lib/cells/coverage.ts'
import { corpus } from '../lib/cells/corpus.ts'
import { execute } from '../lib/cells/machine.ts'
import type { Candidate } from '../lib/cells/types.ts'

const candidates = () => corpus().map(execute)
const byCase = (rows: Candidate[], caseId: string) => rows.find((row) => row.input.case === caseId)!
const bits = (hex: string) =>
    [...Buffer.from(hex, 'hex')].map((byte) => byte.toString(2).padStart(8, '0')).join('')

test('T4 coverage checks 36 IDs and derives groups from verified reached cases', () => {
    const report = coverage(candidates())
    assert.equal(report.rows.length, 36)
    assert.deepEqual(
        report.rows.map((row) => row.id),
        report.rows.map((row) => row.id).toSorted()
    )
    assert.ok(report.rows.every((row) => row.sites > 0 && row.positive.length > 0))
    const refSlice = report.rows.find((row) => row.id === 'PUSHREFSLICE')!
    assert.ok(refSlice.exhausted.includes('load-gas-17'))
    assert.ok(refSlice.exhausted.includes('load-gas-118'))
    assert.ok(!refSlice.positive.includes('load-gas-17'))
    assert.ok(refSlice.positive.includes('load-gas-118'))
    assert.deepEqual(
        byCase(candidates(), 'load-gas-118').trace.events.map((event) => event.kind),
        ['instruction', 'exhaustion']
    )
    const exhaustedThrow = report.rows.find((row) => row.id === 'THROW_SHORT')!
    assert.ok(exhaustedThrow.exhausted.includes('transfer-gas'))
    assert.ok(exhaustedThrow.exceptions.includes('transfer-gas'))
    assert.ok(!exhaustedThrow.positive.includes('transfer-gas'))
    assert.ok(exhaustedThrow.positive.includes('throw-zero'))
    assert.ok(exhaustedThrow.exceptions.includes('throw-zero'))
    assert.equal(report.groups.length, 7)
    assert.equal(
        report.groups.reduce((sum, group) => sum + group.covered.length, 0),
        36
    )
    assert.equal(
        report.groups.reduce((sum, group) => sum + group.missing.length, 0),
        883
    )
    assert.match(report.closureSha256, /^[0-9a-f]{64}$/)
    assert.ok(report.implicit.some((step) => step.source === 'static'))
    assert.ok(report.implicit.some((step) => step.source === 'runtime'))
})

test('the offline CLI lists all per-group differences and both implicit transitions without a verdict', () => {
    const args = [
        join(root, 'tools/tvm/cli.ts'),
        'inventory',
        '--check',
        '--profile',
        'cp0-cells-v1',
        '--json'
    ]
    const result = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }))
    const ledger = coverage(candidates())
    assert.equal(result.proof, 'not-run')
    assert.equal(result.acceptance, 'pending')
    assert.equal(result.comparison, 'matched')
    assert.equal(result.closureSha256, ledger.closureSha256)
    assert.equal(result.coverageSha256, identity(ledger))
    assert.deepEqual(result.groups, ledger.groups)
    assert.deepEqual(result.coverage, ledger.rows)
    assert.deepEqual(
        result.implicit.map((row: { exhausted: number }) => row.exhausted),
        [3, 0]
    )
    assert.deepEqual(
        result.implicit.map((r: { id: string }) => r.id),
        ['implicit-ret', 'implicit-jmpref']
    )
    assert.throws(() => execFileSync(process.execPath, [...args, '--counter'], { stdio: 'ignore' }), {
        status: 2
    })
})

test('rejects a changed runtime opcode ID or exact bits at its trace path', () => {
    const changedId = candidates()
    const first = byCase(changedId, 'copy-0')
    const firstEvent = first.trace.events.find((event) => event.instruction !== null)!
    firstEvent.instruction!.id = 'DROP'
    assert.throws(() => coverage(changedId), /\/cases\/copy-0\/trace\/events\/\d+\/instruction/)

    const changedBits = candidates()
    const second = byCase(changedBits, 'copy-0')
    const secondEvent = second.trace.events.find((event) => event.instruction !== null)!
    secondEvent.instruction!.bits = '00000000'
    assert.throws(() => coverage(changedBits), /\/cases\/copy-0\/trace\/events\/\d+\/instruction/)
})

test('rejects gas-exhausted steps relabeled as successful instructions or forged gas', () => {
    const relabeled = candidates()
    const limited = byCase(relabeled, 'load-gas-17')
    limited.trace.events.find((row) => row.kind === 'exhaustion')!.kind = 'instruction'
    assert.throws(() => coverage(relabeled), /\/cases\/load-gas-17\/trace\/events\/\d+\/halted transition/)

    const forged = candidates()
    const event = byCase(forged, 'load-gas-17').trace.events.find((row) => row.kind === 'exhaustion')!
    event.gasAfter = '0'
    assert.throws(() => coverage(forged), /\/cases\/load-gas-17\/trace\/events\/\d+\/exhaustion/)
})

test('reports exhaustion at implicit return separately from reached returns', () => {
    const all = candidates()
    const empty = byCase(all, 'empty').input
    const limitedReturn = execute({ ...empty, case: 'return-gas-4', gasLimit: '4' })
    const report = coverage([...all, limitedReturn])
    const reached = report.implicit.find(
        (step) => step.id === 'implicit-ret' && step.source === 'runtime' && !step.exhausted
    )
    const exhausted = report.implicit.filter(
        (step) => step.id === 'implicit-ret' && step.source === 'runtime' && step.exhausted
    )
    assert.ok(reached)
    assert.deepEqual(
        exhausted.map((e) => e.case),
        ['create-gas-536', 'load-gas-161', 'load-gas-165', 'return-gas-4']
    )
})

test('fails when a mandatory ID loses all successful runtime events', () => {
    const all = candidates()
    const report = coverage(all)
    const mandatory = report.rows.find((row) => row.id === 'ENDC')!
    const missingCases = new Set(mandatory.positive)
    const remaining = all.filter((candidate) => !missingCases.has(candidate.input.case))
    assert.ok(
        remaining.some((candidate) => codeClosure(decodeBoc(candidate.input.codeBocHex)).ids.includes('ENDC'))
    )
    assert.throws(() => coverage(remaining), /mandatory successful runtime event missing \/coverage\/ENDC/)
})

test('keeps static syntactic sites separate from instructions reached in the trace', () => {
    const all = candidates()
    const empty = byCase(all, 'empty').input
    const staticTail = execute({
        ...empty,
        case: 'static-tail',
        codeBocHex: encodeBoc([{ bits: bits('db30f200'), refs: [] }])
    })
    const original = coverage(all)
    const withTail = coverage([...all, staticTail])
    const oldThrow = original.rows.find((row) => row.id === 'THROW_SHORT')!
    const newThrow = withTail.rows.find((row) => row.id === 'THROW_SHORT')!
    assert.equal(newThrow.sites, oldThrow.sites + 1)
    assert.ok(!newThrow.positive.includes('static-tail'))
})

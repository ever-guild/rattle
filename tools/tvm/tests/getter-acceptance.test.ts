import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { withQualificationSlot } from '../lib/acceptance.ts'
import { closure } from '../lib/closure.ts'
import { hash, digest, identity, read } from '../lib/data.ts'
import { claims, manifest, openGetterReceipt } from '../lib/getter/acceptance.ts'
import { controls } from '../lib/getter/controls.ts'
import { assumptions, prepare } from '../lib/getter/gate.ts'
import { roots } from '../lib/getter/obligations.ts'
import { readArtifacts, suite } from '../lib/getter/qualification.ts'
import { archive } from '../lib/getter/references.ts'
import { fixtures } from '../lib/getter/corpus.ts'
import { origins as checkOrigins } from '../lib/getter/coverage.ts'
import { profile } from '../lib/getter/types.ts'

function scratch(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'getters receipt '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

test('standalone qualification lists each theorem, dependency and negative control', () => {
    assert.deepEqual(claims.flatMap((c) => c.roots).sort(), [...roots].sort())
    for (const [i, c] of claims.entries())
        for (const dependency of c.dependsOn)
            assert.ok(claims.slice(0, i).some((row) => row.id === dependency))
    const { report, names } = controls(suite().cases)
    assert.equal(new Set(report.controls.map((x) => x.id)).size, 27)
    assert.equal(new Set(report.controls.map((x) => x.inputSha256)).size, 27)
    assert.equal(names.length, 17)
    assert.deepEqual(
        report.controls.filter((x) => x.stage === 'consumer').map((x) => x.id),
        [
            'method',
            'code',
            'storage',
            'balance',
            'rate-order',
            'floor',
            'ceiling',
            'total-order',
            'helper',
            'dispatcher-path',
            'missing-leaf',
            'dictionary-key',
            'instruction',
            'load-history',
            'return-address',
            'skipped-step',
            'gas'
        ]
    )
})

test('provenance covers both implicit transitions and every bounded variant exactly once', () => {
    const rows = read<{ id: string; target: string; ton: { file: string } }[]>(join(fixtures, 'origins.json'))
    checkOrigins(rows)
    assert.throws(() => checkOrigins(rows.slice(0, -1)), /provenance/)
    assert.throws(() => checkOrigins([...rows.slice(0, -1), rows[0]]), /provenance/)
    const altered = structuredClone(rows)
    altered[0].target = 'tvm.GetterStep.not-a-rule'
    assert.throws(() => checkOrigins(altered), /Missing model declaration/)
    const escaped = structuredClone(rows)
    escaped[0].ton.file = 'crypto/vm/../other.cpp'
    assert.throws(() => checkOrigins(escaped), /provenance/)
})

test('staging refuses foreign files before invalidation, preserves the first error and isolates the other profile', (t) => {
    const dir = scratch(t)
    const core = join(dir, 'cp0-arith-v1'),
        getters = join(dir, profile),
        staging = join(dir, '.' + profile + '.working')
    for (const path of [core, getters, staging]) mkdirSync(path)
    for (const path of [core, getters]) writeFileSync(join(path, 'receipt.json'), 'old')
    const foreign = join(staging, 'foreign')
    writeFileSync(foreign, 'leave')
    assert.throws(() => withQualificationSlot(dir, false, () => assert.fail(), profile), /Unexpected file/)
    assert.equal(readFileSync(join(getters, 'receipt.json'), 'utf8'), 'old')
    rmSync(foreign)
    const first = new Error('checker refused')
    assert.throws(
        () =>
            withQualificationSlot(
                dir,
                false,
                (slot) => {
                    writeFileSync(join(slot, 'foreign'), 'kept')
                    throw first
                },
                profile
            ),
        (e) => e === first
    )
    assert.equal(readFileSync(join(core, 'receipt.json'), 'utf8'), 'old')
    assert.equal(readFileSync(foreign, 'utf8'), 'kept')
    assert.ok(!existsSync(join(getters, 'receipt.json')))
})

// Build untrusted transport data without issuing a receipt. The opener
// must rederive every semantic record even for a newly supplied digest.
test('a reindexed manifest cannot replace getter results, roots, controls or raw captures', (t) => {
    const dir = scratch(t),
        file = join(dir, 'receipt.json')
    const tools = { checker: process.execPath, core: process.execPath }
    const s = suite(),
        observed = archive(),
        fift = observed.binaries.fift
    const relabelled = { ...observed, origin: 'fresh' as const }
    // Simulate fresh transport for the isolated receipt reader. The full
    // issuer also invokes the reference binaries and rebuilds the contracts.
    const refs = structuredClone(relabelled)
    for (const run of refs.runs) {
        run.lean.stdout = run.lean.stdout.replace('pinned/', 'fresh/')
        run.fift.stdout = run.fift.stdout.replace('pinned/', 'fresh/')
    }
    const proposed = {
        ...prepare(s.cases).statement,
        checkerSha256: digest(tools.checker),
        coreCheckerSha256: digest(tools.core),
        proof: 'checked',
        coreRecheck: 'checked'
    }
    const artifacts = readArtifacts(
        { proof: proposed, references: refs, controls: controls(s.cases).report },
        s.cases,
        tools,
        fift
    )
    const inputs = closure(tools, assumptions)
    const zero = '0'.repeat(64)
    function write(a: typeof artifacts, changes: object = {}) {
        const record = manifest('1'.repeat(40), zero, inputs, s, a, { wallMs: 5, peakKiB: 10 })
        for (const [name, value] of Object.entries({ ...a, receipt: { ...record, ...changes } }))
            writeFileSync(join(dir, name + '.json'), JSON.stringify(value, null, 2) + '\n')
        return hash(readFileSync(file))
    }
    const pin = write(artifacts)
    assert.equal(identity(openGetterReceipt(file, pin, tools, fift).saved), identity(artifacts))
    assert.throws(() => openGetterReceipt(file, zero, tools), /external receipt digest/)
    assert.throws(() => openGetterReceipt(file, pin, tools, zero), /Fift binary/)
    for (const edit of [
        { baseline: null },
        { baseline: { profile: 'cp0-getter-v1', receiptSha256: zero } },
        { fiftSha256: zero },
        { coverageSha256: zero },
        { claims: claims.toReversed() },
        { unknown: true }
    ]) {
        const invalid = write(artifacts, edit)
        assert.throws(() => openGetterReceipt(file, invalid, tools), { status: 5 })
    }
    const changes = structuredClone(s.ledger)
    changes.selectors[0].path.reverse()
    const changed = write(artifacts, { coverage: changes, coverageSha256: identity(changes) })
    assert.throws(() => openGetterReceipt(file, changed, tools), /coverage/)
    assert.throws(
        () => readArtifacts({ ...artifacts, references: observed }, s.cases, tools, fift),
        /fresh getter captures/
    )
    const archivePin = write({ ...artifacts, references: relabelled })
    assert.throws(() => openGetterReceipt(file, archivePin, tools, fift), /Different getter invocation/)
    assert.throws(() => readArtifacts(artifacts, s.cases, tools, zero), /Fift identity/)
    for (const mutate of [
        (a: typeof artifacts) => {
            a.proof.roots.pop()
        },
        (a: typeof artifacts) => {
            a.proof.cases[0].traceSha256 = zero
        },
        (a: typeof artifacts) => {
            a.controls.controls[0].reason = 'unsupported'
        },
        (a: typeof artifacts) => {
            a.references.runs[1] = a.references.runs[0]
        },
        (a: typeof artifacts) => {
            const r = a.references.runs[0].lean
            const output = JSON.parse(r.stdout)
            output.stack = ['1']
            r.stdout = JSON.stringify(output)
        }
    ]) {
        const bad = structuredClone(artifacts)
        mutate(bad)
        const invalid = write(bad)
        assert.throws(
            () => openGetterReceipt(file, invalid, tools),
            (e) => !!e && typeof e === 'object' && 'status' in e && [4, 5].includes(Number(e.status))
        )
    }
})

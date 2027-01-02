import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { dependencies } from './dependencies.mjs'
import { Evidence, inventory, unchanged } from './evidence.mjs'
import { applicationClosure, checkedRoots, coreResult, elaboration, sha256 } from './read.mjs'

const source = [
    'src/Lib.antt: 1 declaration(s) admitted, 0 rejected, 0 with holes',
    'antt-project.json: 1 library checked together: 1 module(s), 1 declaration(s) admitted, 0 not, in 0.01 s'
].join('\n')
const header = '"cache": 1 module checked; not checked: 0 files with statements alone, 0 second files with the same items; not read: 1 other file, the folder "cache/records"'
const hash = 'a'.repeat(64)
const claim = { native: ['nat'], files: [{ path: 'cache', count: 1 }], roots: { 'A.sum': hash } }
const statement = '-- content hash of the statement of "A.sum": ' + hash + '; 0 level parameters'
const dependency = '-- content hash of "A.dependency": ' + 'c'.repeat(64)
const log = [
    'kernel: new', header, 'kernel: proved', header, 'checked: 4 items',
    'native extensions enabled: nat; items that took an answer from native code: 2',
    dependency, statement, '-- it rests on 3 other items; items that took an answer from native code: 2; axioms: none', 'passed'
].join('\n')
const closure = sha256(log.split('\n').slice(5).join('\n'))

function detailed(rows) {
    return log.replace('\npassed', [
        '', '-- root-hashes-v1 "A.sum" ' + rows.length,
        ...rows, '-- end-root-hashes-v1', 'passed'
    ].join('\n'))
}

const proofGraph = [
    '-- data "A.D" ' + hash,
    '-- record "A.R" ' + hash,
    '-- def "A.alias" ' + hash + ' ' + 'c'.repeat(64),
    '-- def "A.sum" ' + hash + ' ' + 'd'.repeat(64)
]

test('Review the exact rows used for one statement from the recorded kernel log', () => {
    const report = detailed(proofGraph)
    const result = checkedRoots(report, { ...claim, closure })
    const root = { ...result.statements[0], statement: '"A.sum" : Type 0' }
    const proof = { roots: [root], items: result.items, hashes: result.contents }
    const baseline = { format: 'rattle-release-proofs-v1', profiles: { sums: proof } }
    const candidate = { baseline, digest: sha256(JSON.stringify(baseline)) }
    const view = (log, name = root.name) => dependencies(candidate, 'sums', name, log)
    const graph = view(report)
    assert.ok(graph.startsWith(root.statement + '\n'))
    assert.ok(graph.includes(proofGraph.join('\n')))
    assert.throws(() => view(report, 'A.alias'), /No such proof/)
    assert.throws(() => view(report.replace(proofGraph[2], proofGraph[2].replace('c'.repeat(64), hash))),
        /Different proof log/)
    assert.throws(() => view(report.replace('checked: 4 items', 'checked: 3 items')), /Different proof log/)
    root.statement = 'different'
    assert.throws(() => view(report), /changed proof reference/)
})

test('A changed body below a stable statement changes the root graph', () => {
    const report = detailed(proofGraph)
    const read = text => checkedRoots(text, { ...claim, closure })
    const before = read(report)
    const after = read(report.replace(proofGraph[2], proofGraph[2].replace('c'.repeat(64), 'f'.repeat(64))))
    assert.equal(before.statements[0].hash, after.statements[0].hash)
    assert.equal(before.statements[0].graph.count, 4)
    assert.notEqual(before.statements[0].graph.digest, after.statements[0].graph.digest)
    assert.notEqual(before.contents, after.contents)
    assert.equal(before.pinned, closure)
    for (const bad of [
        log, report.replace('v1', 'v2'), report.replace('v1 "A.sum"', 'v1 "A.other"'),
        report.replace('v1 "A.sum" 4', 'v1 "A.sum" 3'),
        report.replace(proofGraph[2], ''), report.replace(proofGraph[2], proofGraph[1]),
        report.replace(proofGraph[2], proofGraph[2].slice(0, -3)),
        report.replace(proofGraph[3], proofGraph[3].replace('A.sum', 'A.other')),
        report.replace('-- end-root-hashes-v1', ''),
        report.replace('-- end-root-hashes-v1', '-- end-root-hashes-v1\n' + proofGraph[1])
    ]) assert.throws(() => read(bad))
})

test('Only receipt values bound to the same build may vary in an application graph', () => {
    const type = '1'.repeat(64)
    const value = '2'.repeat(64)
    const receipt = '"Application.expected" ' + type + ' ' + value
    const row = '-- content hash of "Application.expected": ' + type + ' ' + value
    const report = detailed([proofGraph[0], '-- def ' + receipt, '-- def ' +
        receipt.replace('expected', 'Kit.produced'), proofGraph[3]]).replace(dependency, row)
    const closure = applicationClosure(log.replace(dependency, row).split('\n').slice(5))
    const read = text => checkedRoots(text, { ...claim, application: true, closure })
    const before = read(report)
    const after = read(report.replaceAll(value, '3'.repeat(64)))
    assert.deepEqual(before.statements, after.statements)
    assert.notEqual(before.contents, after.contents)
    assert.throws(() => read(report.replace(receipt, receipt.replace(value, hash))), /Different receipt/)
    assert.throws(() => read(report.replace(receipt, receipt.replace(type, hash))), /Different receipt/)
})

function scratch(t) {
    const dir = mkdtempSync(join(tmpdir(), 'recheck-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

test('Count every checked module and declaration', () => {
    assert.deepEqual(elaboration(source), { modules: 1, declarations: 1 })
    for (const bad of [
        source.replace('0 with holes', '1 with holes'),
        source.replace('0 rejected', '1 rejected'),
        source.replace('1 module', '2 module'),
        source.replace('1 declaration', '0 declaration'),
        source + '\n1 item(s) on trust',
        source + '\n1 axiom',
        source + '\n2 axioms',
        source + '\n2 holes',
        source + '\nskipped'
    ]) assert.throws(() => elaboration(bad))
})

test('Read the named statement and its assumptions from both reports', () => {
    const checked = coreResult(log, { ...claim, closure, hashes: true })
    assert.deepEqual(checked.kernels.map(k => k.name), ['new', 'proved'])
    assert.equal(checked.statements[0].hash, hash)
    const printed = '"A.sum" : Type 0'
    const text = coreResult(log.replace(statement, printed), { ...claim, closure, hashes: false })
    assert.equal(text.statements[0].text, printed)
    assert.equal(text.statements[0].assumptions, checked.statements[0].assumptions)
    const deferred = log.replace('checked; not', 'checked; left for last: 1 large proof; not')
    assert.deepEqual(coreResult(deferred, { ...claim, closure, hashes: true }), checked)
})

test('Bind the application receipt type and every other dependency to the reviewed export', () => {
    const type = '1'.repeat(64)
    const value = '2'.repeat(64)
    const expected = '-- content hash of "Application.expected": ' + type + ' ' + value
    const produced = expected.replace('expected', 'Kit.produced')
    const report = log.replace(dependency, [dependency, expected, produced].join('\n'))
    const closure = applicationClosure(report.split('\n').slice(5))
    const read = text => coreResult(text, { ...claim, closure, hashes: true, application: true })
    const before = read(report)
    const after = read(report.replaceAll(value, '3'.repeat(64)))
    assert.equal(before.pinned, after.pinned)
    assert.notEqual(before.contents, after.contents)
    assert.throws(() => read(report.replace(value, '3'.repeat(64))), /Different application receipts/)
    assert.throws(() => read(report.replaceAll(type, '4'.repeat(64))), /dependency closure changed/)
    assert.throws(() => read(report.replace(dependency, dependency + ' ' + value)), /dependency closure changed/)
    assert.throws(() => read(report.replace(expected, '')), /Missing expected/)
    assert.throws(() => read(report.replace(produced, expected)), /Repeated application receipt/)
    assert.throws(() => read(report.replace(produced, '')), /dependency closure changed/)
    assert.throws(() => read(report.replace(value, 'missing')), /Missing expected/)
    const single = report.replace(produced + '\n', '')
    const pin = applicationClosure(single.split('\n').slice(5))
    assert.notEqual(pin, closure)
    assert.equal(coreResult(single, { ...claim, application: true, closure: pin, hashes: true }).pinned, pin)
    assert.throws(() => coreResult(single, { ...claim, closure: pin, hashes: true }), /dependency closure changed/)
})

test('Reject a dependency body change when root identity and item count stay equal', () => {
    const changed = log.replace('c'.repeat(64), 'd'.repeat(64))
    const changedClosure = sha256(changed.split('\n').slice(5).join('\n'))
    const changedResult = coreResult(changed, { ...claim, closure: changedClosure, hashes: true })
    const originalResult = coreResult(log, { ...claim, closure, hashes: true })
    assert.equal(changedResult.items, originalResult.items)
    assert.deepEqual(changedResult.statements, originalResult.statements)
    assert.notEqual(changedResult.contents, originalResult.contents)
    assert.throws(() => coreResult(changed, { ...claim, closure, hashes: true }), /dependency closure changed/)
})

test('Normalize away input paths while pinning every semantic hash line', () => {
    const moved = log.replaceAll('"cache"', '"/tmp/other-cache"')
    assert.equal(coreResult(moved, { ...claim, closure, hashes: true,
        files: [{ path: '/tmp/other-cache', count: 1 }] }).contents, closure)
    assert.throws(() => coreResult(log, { ...claim, hashes: true }), /dependency closure changed/)
})

test('Stop on the wrong kernel, count, profile, claim, dependency or verdict', () => {
    for (const bad of [
        log.replace('kernel: proved', 'kernel: new'),
        log.replace('1 module checked', '0 modules checked'),
        log.replace('0 files with statements alone', '1 file with statements alone'),
        log.replace('0 second files', '1 second file'),
        log.replace('nat;', 'nat, char;'),
        log.replace('A.sum', 'A.other'),
        log.replace(hash, 'b'.repeat(64)),
        log.replace('axioms: none', 'axioms: A.lemma'),
        log.replace(statement + '\n', ''),
        log.replace('passed', 'refused')
    ]) assert.throws(() => coreResult(bad, { ...claim, closure, hashes: true }))
    assert.throws(() => coreResult(log, { ...claim, closure, roots: {}, hashes: true }))
    assert.throws(() => coreResult(log, { ...claim, closure, roots: { 'A.sum': hash, 'A.more': hash }, hashes: true }))
})

test('Account for matching copies only in the reviewed library', () => {
    const repeated = log.replaceAll('0 second files', '1 second file')
    const options = { ...claim, closure, hashes: true, files: [{ path: 'cache', count: 2 }], copies: { cache: 1 } }
    const result = coreResult(repeated, options)
    assert.deepEqual(result.kernels.map(k => k.checked), [1, 1])
    assert.throws(() => coreResult(log, options), /Incomplete/)
    assert.throws(() => coreResult(repeated, { ...options, copies: {} }), /Incomplete/)
    assert.throws(() => coreResult(repeated, { ...options, copies: { other: 1 } }), /Unknown/)
    assert.throws(() => coreResult(repeated, { ...options, files: [...options.files, ...options.files] }), /Repeated/)
})

test('Library assumptions cannot appear in the named claim', () => {
    const context = '-- what has no proof, with all that it mentions\naxiom "Prim.Axiom.ac" : "Prim.Axiom.Ac"\n'
    const text = log.replace('native extensions enabled', context + 'native extensions enabled')
        .replace(statement, '"A.sum" : Type 0')
    const options = { ...claim, hashes: false, background: ['Prim.Axiom.ac'] }
    assert.ok(coreResult(text, options))
    assert.throws(() => coreResult(text, claim), /axioms/)
    assert.throws(() => coreResult(text.replace('Prim.Axiom.ac', 'A.fresh'), options), /Unapproved/)
    assert.throws(() => coreResult(text.replace('axioms: none', 'axioms: Prim.Axiom.ac'), options), /assumptions/)
})

test('Read only the exports that antt-core checks and keep the original input digest', t => {
    const dir = scratch(t)
    assert.throws(() => inventory(dir, true), /No modules/)
    for (const sub of ['records', 'long']) mkdirSync(join(dir, sub))
    for (const sub of ['', 'records', 'long']) writeFileSync(join(dir, sub, 'proof.oantt'), sub)
    const inputs = inventory(dir, true)
    assert.equal(inputs.count, 2)
    writeFileSync(join(dir, 'long/proof.oantt'), 'other')
    assert.throws(() => unchanged(inputs, inventory(dir, true), 'proof'), /Changed inputs/)
})

test('An installed compiler can exercise a proof without qualifying a candidate', t => {
    const dir = scratch(t)
    for (const [label, scope, version, eligible] of [
        ['local', 'installed release', '1', false],
        ['different', 'release candidate', '2', false],
        ['same', 'release candidate', '1', true]
    ]) {
        const run = new Evidence(join(dir, label), dir)
        run.data.scope = scope
        run.data.revision = '1'
        run.data.tools.rattle = { ...run.data.tools.node, version }
        run.data.checks.program = {}
        run.finish(['program'])
        assert.equal(run.data.release_eligible, eligible)
    }
})

test('Keep the failed stage and never accept a missing or timed out checker', t => {
    const dir = scratch(t)
    const evidence = new Evidence(join(dir, 'checks'), dir, 1, 2000)
    assert.throws(() => evidence.tool('antt-core'), /ENOENT/)
    assert.equal(evidence.data.stage, 'antt-core version')
    assert.throws(() => evidence.run('refusal', process.execPath, ['-e', 'process.exit(1)']), /got 1/)
    assert.throws(() => evidence.run('budget', process.execPath, ['-e', 'process.exit(3)'], { expected: 3 }), /got 3/)
    assert.equal(evidence.data.steps.at(-1).exit, 3)
    evidence.timeout = 20
    assert.throws(() => evidence.run('wait', process.execPath, ['-e', 'setInterval(() => {}, 1000)']), /ETIMEDOUT/)
    assert.equal(evidence.data.stage, 'wait')
    assert.throws(() => new Evidence(join(dir, 'checks'), dir), /EEXIST/)
})

test('Require two identical reports and the full set of profiles', t => {
    const dir = scratch(t)
    const evidence = new Evidence(join(dir, 'reports'), dir)
    const first = { roots: [{ name: 'A.sum', text: 'Type 0', hash }] }
    assert.throws(() => evidence.accept('sum', first), /Missing check/)
    assert.throws(() => evidence.accept('sum', first, { ...first, hashes: 'different' }), /Different kernel/)
    assert.throws(() => evidence.finish(['sum']), /Missing required proof/)
    assert.equal(evidence.data.status, 'pending')
})

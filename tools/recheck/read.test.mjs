import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Evidence, inventory, unchanged } from './evidence.mjs'
import { coreResult, elaboration } from './read.mjs'

const source = [
    'src/Lib.antt: 1 declaration(s) admitted, 0 rejected, 0 with holes',
    'antt-project.json: 1 library checked together: 1 module(s), 1 declaration(s) admitted, 0 not, in 0.01 s'
].join('\n')
const header = '"cache": 1 module checked; not checked: 0 files with statements alone, 0 second files with the same items; not read: 1 other file, the folder "cache/records"'
const hash = 'a'.repeat(64)
const claim = { native: ['nat'], files: [{ path: 'cache', count: 1 }], roots: { 'A.sum': hash } }
const statement = '-- content hash of the statement of "A.sum": ' + hash + '; 0 level parameters'
const log = [
    'kernel: new', header, 'kernel: proved', header, 'checked: 4 items',
    'native extensions enabled: nat; items that took an answer from native code: 2',
    statement, '-- it rests on 3 other items; items that took an answer from native code: 2; axioms: none', 'passed'
].join('\n')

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
    const checked = coreResult(log, { ...claim, hashes: true })
    assert.deepEqual(checked.kernels.map(k => k.name), ['new', 'proved'])
    assert.equal(checked.statements[0].hash, hash)
    const printed = '"A.sum" : Type 0'
    const text = coreResult(log.replace(statement, printed), { ...claim, hashes: false })
    assert.equal(text.statements[0].text, printed)
    assert.equal(text.statements[0].assumptions, checked.statements[0].assumptions)
    const deferred = log.replace('checked; not', 'checked; left for last: 1 large proof; not')
    assert.deepEqual(coreResult(deferred, { ...claim, hashes: true }), checked)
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
    ]) assert.throws(() => coreResult(bad, { ...claim, hashes: true }))
    assert.throws(() => coreResult(log, { ...claim, roots: {}, hashes: true }))
    assert.throws(() => coreResult(log, { ...claim, roots: { 'A.sum': hash, 'A.more': hash }, hashes: true }))
})

test('Account for matching copies only in the reviewed library', () => {
    const repeated = log.replaceAll('0 second files', '1 second file')
    const options = { ...claim, hashes: true, files: [{ path: 'cache', count: 2 }], copies: { cache: 1 } }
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

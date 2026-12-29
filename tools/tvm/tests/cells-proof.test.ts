import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { replay } from '../lib/bundle.ts'
import { checkProject, CheckFailure, sources, stage } from '../lib/consumer.ts'
import { identity, parse } from '../lib/data.ts'
import { openBundle, publish } from '../lib/files.ts'
import { verify } from '../lib/proof.ts'
import { saveCells } from '../lib/cells/bundle.ts'
import { checkControls, controls } from '../lib/cells/controls.ts'
import { corpus } from '../lib/cells/corpus.ts'
import { candidate } from '../lib/cells/gate.ts'
import { inspect, roots } from '../lib/cells/obligations.ts'
import { checkCases, suite } from '../lib/cells/qualification.ts'
import { checkInput, instances, literal } from '../lib/cells/witness.ts'

const inputs = corpus()
const get = (name: string) => inputs.find((x) => x.case === name)!
const encode = (id: string) => Buffer.from(JSON.stringify(get(id)))
function scratch(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'cells proof '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

test('every positive trace has a canonical input and a checked cutoff keeps the exact continuation', () => {
    for (const input of inputs) {
        const full = candidate(input)
        const text = literal(full)
        checkInput(text, input)
        for (let fuel = 1; fuel < full.trace.events.length; fuel++) {
            const shorter = candidate({ ...input, fuel })
            assert.equal(shorter.outcome.kind, 'cutoff', input.case)
            assert.deepEqual(shorter.trace.events, full.trace.events.slice(0, fuel))
            assert.deepEqual(shorter.trace.states, full.trace.states.slice(0, fuel + 1))
        }
    }
    const input = get('null-input')
    const source = literal(candidate(input))
    assert.throws(() => checkInput(source.replace('181, 238', '182, 238'), input), { status: 3 })
    assert.throws(() => checkInput(source.replace('args = [ S.absent', 'args = [ S.cell 0'), input), {
        status: 5
    })
    assert.throws(() => checkInput(source.replace('I.neg_succ 8', 'I.neg_succ 7'), input), { status: 3 })
})

test('failed setup retains the real rejection and replay detects rewritten reports and proof witnesses', (t) => {
    const dir = scratch(t),
        checker = join(dir, 'reject')
    writeFileSync(checker, '#!/bin/sh\necho "src/Cells.antt:1:1: TypeMismatch: wrong result" >&2\nexit 1\n', {
        mode: 0o700
    })
    const saved = saveCells(
        dir,
        'prove',
        encode('dict-max'),
        { checker, core: checker },
        join(dir, 'missing')
    )
    assert.equal(saved.status, 3)
    assert.equal(saved.comparison, 'incomplete')
    assert.equal(saved.proof, 'rejected')
    const result = replay(saved.bundle, saved.indexSha256)
    assert.equal(result.status, 3)
    assert.equal(result.proof, 'not-run')
    assert.equal(result.comparison, 'incomplete')
    const { expected, records } = openBundle(saved.bundle, saved.indexSha256)
    const files = Object.fromEntries(expected.map((p, i) => [p, parse(records[i])])) as Record<
        string,
        Record<string, unknown>
    >
    const proof = files['proof.json'],
        report = files['report.json']
    for (const edit of [
        { roots: (proof.roots as string[]).slice(1) },
        { generatedSha256: identity({}) },
        { cases: [{ ...(proof.cases as object[])[0], closureSha256: identity([]) }] }
    ]) {
        const changed = { ...proof, ...edit }
        const bad = publish(dir, 'tvm.index.v1', {
            ...files,
            'proof.json': changed,
            'report.json': { ...report, proofSha256: identity(changed) }
        })
        assert.throws(() => replay(bad.bundle, bad.indexSha256), { status: 5 })
    }
})

const antt = process.env.RATTLE_TVM_ANTT,
    core = process.env.RATTLE_TVM_CORE
if (core) {
    assert.ok(antt)
    const tools = { checker: resolve(antt), core: resolve(core) }
    test('both kernels check every frozen T4 run, the constructive step rules and the data laws', () => {
        const { cases } = suite()
        const proof = checkCases(cases, tools)
        assert.equal(proof.cases.length, 90)
        assert.equal(proof.proof, 'checked')
        assert.equal(proof.coreRecheck, 'checked')
        assert.deepEqual(proof.roots, roots)
    })
    test('all negative cell controls reach their expected boundary or kernel judgment', () => {
        assert.deepEqual(checkControls(tools), controls().report)
    })
    test('the checker rejects substituted output literals, a duplicate batch leaf and weakened reachability', () => {
        const cases = ['empty', 'copy-7'].map((x) => candidate(get(x)))
        const prefix = candidate({ ...get('restore-registers'), fuel: 5 })
        assert.equal(prefix.outcome.kind, 'cutoff')
        assert.ok(prefix.trace.frames.length > 0)
        cases.push(prefix)
        const { files } = sources([]),
            generated = instances(cases)
        stage(files, generated, (dir, audit) =>
            checkProject(
                dir,
                audit,
                tools.checker,
                tools.core,
                Object.keys(generated),
                roots,
                (types, output) => {
                    inspect(types, output, cases)
                    const substitute = (source: string, replacement: string) => {
                        const changed = output.replace(source, replacement)
                        assert.notEqual(changed, output)
                        assert.throws(() => inspect(types, changed, cases), { status: 3 })
                    }
                    substitute('"TvmConsumer.CellCase0.bytes" =', '"TvmConsumer.CellCase0.bytes" = wrong ')
                    substitute(
                        '"TvmConsumer.CellCase0.expected" =',
                        '"TvmConsumer.CellCase0.expected" = wrong '
                    )
                    substitute('"TvmConsumer.Cells.Reached" =', '"TvmConsumer.Cells.Reached" = wrong ')
                    substitute('record "tvm.CellState.Frame" :', 'record "tvm.CellState.Frame" : wrong')
                    const tag = 'TvmConsumer.CellBatch.checked'
                    const bad = new Map(types)
                    bad.set(tag, types.get(tag)!.replaceAll('CellCase1', 'CellCase0'))
                    assert.throws(() => inspect(bad, output, cases), { status: 3 })
                }
            )
        )
        const key = 'tvm-model/consumer/src/Cells.antt'
        const original = files.get(key)!.toString()
        const weakened = original.replace(
            'Request fuel l bytes rows xs s × Chain l s ms t',
            'Request fuel l bytes rows xs s'
        )
        assert.notEqual(weakened, original)
        files.set(key, Buffer.from(weakened))
        stage(files, generated, (dir, audit) => {
            assert.throws(
                () =>
                    checkProject(
                        dir,
                        audit,
                        tools.checker,
                        tools.core,
                        Object.keys(generated),
                        roots,
                        (types, out) => inspect(types, out, cases)
                    ),
                (e) =>
                    e instanceof CheckFailure &&
                    e.phase === 'core' &&
                    e.status === 3 &&
                    e.message.includes('Changed cell semantics')
            )
        })
    })
    test('a proof bundle replays offline and verifies afresh without donor checkouts', (t) => {
        const dir = scratch(t)
        const saved = saveCells(dir, 'prove', encode('restore-registers'), tools)
        assert.equal(saved.status, 0, saved.message)
        assert.equal(saved.comparison, 'matched')
        const before = replay(saved.bundle, saved.indexSha256)
        assert.equal(before.proof, 'not-run')
        assert.equal(before.comparison, 'matched')
        const after = verify(saved.bundle, saved.indexSha256, tools)
        assert.equal(after.status, 0)
        assert.equal(after.proof, 'checked')
        assert.equal(after.coreRecheck, 'checked')
    })
}

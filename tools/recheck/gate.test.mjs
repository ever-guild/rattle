import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cases, modeIds, selections } from './cases.mjs'
import { parseLibtest, progressLog, readSoundnessRows, recordState, summarize } from './gate.mjs'

const testName = 'tests::carried::linked::a_check_is_refused_if_old_parts_cannot_be_removed'
const passing = [
    'running 1 test',
    `test ${testName} ... ok`,
    'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 6381 filtered out; finished in 0.01s'
].join('\n')

const row = (id, status, description = 'soundness claim') => `| ${id} | Dec 26 | ${description} | F | ${status} |`

test('An interrupted gate keeps the last command without a release verdict', t => {
    const dir = mkdtempSync(join(tmpdir(), 'antt-p1-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const metadata = { releaseRevision: 'a'.repeat(40), selectionCount: 2 }
    const log = progressLog(dir, metadata)
    log('run', { selection: 'first' })
    log('result', { selection: 'first', testStatus: 'passed' })
    log('run', { selection: 'second' })
    assert.throws(() => progressLog(dir, metadata), { code: 'EEXIST' })
    const lines = readFileSync(join(dir, 'progress.jsonl'), 'utf8').trim().split('\n')
    assert.deepEqual(lines.map(line => JSON.parse(line)), [
        { event: 'start', ...metadata },
        { event: 'run', selection: 'first' },
        { event: 'result', selection: 'first', testStatus: 'passed' },
        { event: 'run', selection: 'second' }
    ])
    assert.equal(existsSync(join(dir, 'report.json')), false)
})

function currentOpenRows() {
    return readSoundnessRows(cases.map(item => row(item.record, 'open (listed)')).join('\n'))
}

function receipt(id, testStatus = 'passed') {
    const selection = selections.find(item => item.id === id)
    assert.ok(selection, `unknown selection ${id}`)
    return { selection: id, issue: selection.issue, mode: selection.mode, testStatus }
}

test('accepts a complete passing exact Rust test result', () => {
    const parsed = parseLibtest(passing, '', testName, 0)
    assert.deepEqual(parsed.tests, [{ name: testName, status: 'ok' }])
})

test('rejects missing, ignored, duplicate, failed, nonzero and inconclusive results', () => {
    assert.throws(() => parseLibtest(`running 1 test\ntest ${testName} ... ok`, '', testName, 0), /without a complete summary/)
    assert.throws(() => parseLibtest('running 1 test\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 10 filtered out; finished in 0.00s', '', testName, 0), /omitted a selected test/)
    assert.throws(() => parseLibtest(passing.replace('... ok', '... ignored').replace('1 passed; 0 failed; 0 ignored', '0 passed; 0 failed; 1 ignored'), '', testName, 0), /ignored/)
    const duplicate = passing.replace('running 1 test', 'running 2 tests')
        .replace('test result: ok. 1 passed;', `test ${testName} ... ok\ntest result: ok. 2 passed;`)
        .replace('6381 filtered out', '6380 filtered out')
    assert.throws(() => parseLibtest(duplicate, '', testName, 0), /Duplicate test result/)
    const failed = passing.replace('... ok', '... FAILED')
        .replace('test result: ok. 1 passed; 0 failed', 'test result: FAILED. 0 passed; 1 failed')
    assert.throws(() => parseLibtest(failed, '', testName, 0), /summary counts|failure/i)
    assert.throws(() => parseLibtest(passing, '', testName, 3), /exited 3/)
    assert.throws(() => parseLibtest(passing + '\nINCONCLUSIVE', '', testName, 0), /inconclusive/i)
    assert.throws(() => parseLibtest(passing, '', 'different::test', 0), /does not match/)
})

test('maps each declared exact selection to one issue and one required mode', () => {
    assert.equal(cases.length, 8)
    assert.equal(cases.reduce((count, item) => count + item.modes.length, 0), 31)
    assert.equal(selections.length, 111)
    assert.equal(new Set(selections.map(item => item.id)).size, selections.length)
    const expectedModes = {
        94: ['host_entry', 'host_plugin', 'linked_steps'],
        95: ['cli_source_file', 'cli_project_or_folder', 'cli_interfaces_trusted', 'cli_recheck_links'],
        96: ['cli_project_or_folder', 'cli_interfaces_trusted', 'cli_recheck_links', 'host_entry', 'linked_steps'],
        97: ['cli_project_or_folder', 'host_entry', 'linked_steps'],
        98: ['cli_source_file', 'cli_project_or_folder', 'cli_interfaces_trusted', 'cli_recheck_links', 'host_entry', 'host_plugin', 'linked_steps'],
        99: ['host_entry', 'host_plugin'],
        100: ['host_entry', 'host_plugin'],
        101: ['cli_source_file', 'cli_project_or_folder', 'cli_interfaces_trusted', 'host_entry', 'host_plugin']
    }
    for (const item of cases) assert.deepEqual(item.modes.map(mode => mode.id), expectedModes[item.issue])
    for (const selection of selections) {
        const owner = cases.find(item => item.issue === selection.issue)
        assert.ok(owner)
        assert.ok(modeIds.includes(selection.mode))
        const mode = owner.modes.find(item => item.id === selection.mode)
        assert.ok(mode?.selections.includes(selection.id) || owner.supporting?.includes(selection.id))
        assert.deepEqual(selection.args.slice(-3), ['--', '--show-output', '--exact'])
        assert.equal(selection.args.filter(arg => arg === selection.filter).length, 1)
        assert.match(selection.testPath, /^crates\/[a-z0-9-]+\/(?:src\/|tests\/)/)
        assert.equal(selection.testPath.startsWith('/'), false)
    }
})

test('a passing test never closes an open F record', () => {
    const rows = currentOpenRows()
    const state = recordState(cases.find(item => item.issue === 96), rows)
    assert.equal(state.status, 'open')
    const report = summarize([receipt('96-stale-axiom')], rows)
    const c93 = report.cases.find(item => item.record === 'C93')
    assert.equal(c93.status, 'pending')
    assert.equal(c93.recordStatus, 'open')
    const linkedC125 = summarize(selections.filter(item => item.issue === 94).map(item => receipt(item.id)), rows)
    assert.equal(linkedC125.modes.find(item => item.record === 'C125' && item.mode === 'linked_steps').status, 'passed')
    assert.equal(linkedC125.cases.find(item => item.record === 'C125').recordStatus, 'open')
    assert.equal(linkedC125.cases.find(item => item.record === 'C125').status, 'pending')
    const e280 = summarize(selections.filter(item => item.issue === 101).map(item => receipt(item.id)), rows)
    const sourceMode = e280.modes.find(item => item.record === 'E280' && item.mode === 'cli_source_file')
    assert.equal(sourceMode.status, 'passed')
    assert.equal(e280.cases.find(item => item.record === 'E280').status, 'pending')
    for (const id of ['96-live-lower-race', '96-native-extension', '96-copied-records', '97-membership',
        '97-entry', '97-carried', '97-mount', '97-host-names', '97-arguments', '97-forwarded-cache',
        '97-sibling', '97-stop',
        '98-strict-source', '98-builtins', '98-entry-mode', '98-project-boundary', '98-host-mode', '98-unused-plugin',
        '98-host-stack', '98-native-profile', '98-core-pin', '101-hidden-operator', '101-hidden-axiom-identity',
        '101-e269-covered-module', '101-e269-identity', '101-e190-header-order', '101-e190-body-order']) {
        const owner = selections.find(item => item.id === id)
        const rest = selections.filter(item => item.issue === owner.issue && item.id !== id)
        const partial = summarize(rest.map(item => receipt(item.id)), rows)
        const mode = partial.modes.find(item => item.issue === owner.issue && item.mode === owner.mode)
        assert.equal(mode.status, 'pending')
        assert.deepEqual(mode.missing, [id])
    }
    const failedE280 = summarize([
        ...selections.filter(item => item.issue === 101 && item.id !== '101-conflict-control').map(item => receipt(item.id)),
        receipt('101-conflict-control', 'failed')
    ], rows)
    assert.equal(failedE280.cases.find(item => item.record === 'E280').status, 'blocked')
})

test('Require the re-exported child check even when every C104 mode passes', () => {
    const rows = readSoundnessRows(cases.map(item =>
        row(item.record, item.record === 'C104' ? 'Dec 27. [Facade](../crates/antt-elab/src/tests/axioms.rs).' : 'open')
    ).join('\n'))
    const records = selections.filter(item => item.issue === 97 && item.id !== '97-public-child')
        .map(item => receipt(item.id))
    const result = entries => summarize(entries, rows).cases.find(item => item.issue === 97)
    const missing = result(records)
    assert.deepEqual(missing.pendingModes, [])
    assert.deepEqual(missing.pendingSupporting, ['97-public-child'])
    assert.equal(missing.status, 'pending')
    assert.equal(result([...records, receipt('97-public-child', 'failed')]).status, 'blocked')
    assert.equal(result([...records, receipt('97-public-child')]).status, 'complete')
})

test('a closed record needs compatible linked soundness evidence and every case mode', () => {
    const e291 = cases.find(item => item.record === 'E291')
    const acceptedLine = row('E291', 'Dec 26. [Module paths](../crates/antt-elab/tests/unreadable_module_paths.rs). [CLI paths](../crates/antt/tests/cli_out_of_sight.rs).')
    const rows = readSoundnessRows([...cases.filter(item => item.record !== 'E291').map(item => row(item.record, 'open (listed)')), acceptedLine].join('\n'))
    const receipts = selections.filter(item => item.issue === 95).map(item => receipt(item.id))
    const complete = summarize(receipts, rows)
    assert.equal(complete.cases.find(item => item.record === 'E291').status, 'complete')
    assert.ok(complete.pendingModes.length > 0)
    const withoutLinkedMode = summarize(receipts.slice(0, -1), rows)
    const case95 = withoutLinkedMode.cases.find(item => item.record === 'E291')
    assert.equal(case95.status, 'pending')
    assert.ok(case95.pendingModes.includes('cli_recheck_links'))
    const staleRefs = readSoundnessRows([...cases.filter(item => item.record !== 'E291').map(item => row(item.record, 'open (listed)')),
        row('E291', 'Dec 26. [Different test](../crates/antt/tests/other.rs).')].join('\n'))
    assert.equal(recordState(e291, staleRefs).status, 'unverified')
    const wrongClass = readSoundnessRows(row('E291', 'Dec 26. [Module paths](../crates/antt-elab/tests/unreadable_module_paths.rs). [CLI paths](../crates/antt/tests/cli_out_of_sight.rs).').replace('| F |', '| S |'))
    assert.throws(() => recordState(e291, wrongClass), /no longer has F classification/)
    const c125 = cases.find(item => item.record === 'C125')
    const acceptedC125 = readSoundnessRows([...cases.filter(item => item.record !== 'C125').map(item => row(item.record, 'open (listed)')),
        row('C125', 'Dec 26. [Clean retry](../crates/antt-elab/src/tests/carried/record.rs).')].join('\n'))
    const linked = selections.filter(item => item.issue === 94 && item.mode === 'linked_steps')
    const onlyLinked = summarize(linked.map(item => receipt(item.id)), acceptedC125)
    const allHosts = summarize(selections.filter(item => item.issue === 94).map(item => receipt(item.id)), acceptedC125)
    assert.equal(allHosts.cases.find(item => item.record === 'C125').status, 'complete')
    assert.equal(recordState(c125, acceptedC125).status, 'accepted')
    assert.equal(onlyLinked.cases.find(item => item.record === 'C125').status, 'pending')
    assert.deepEqual(onlyLinked.cases.find(item => item.record === 'C125').pendingModes, ['host_entry', 'host_plugin'])
})

test('rejects duplicate, unknown, and misrouted receipts', () => {
    const rows = currentOpenRows()
    assert.throws(() => summarize([receipt('96-stale-axiom'), receipt('96-stale-axiom')], rows), /Duplicate selection receipt/)
    assert.throws(() => summarize([{ selection: 'unknown', issue: 99, mode: 'host_plugin', testStatus: 'passed' }], rows), /Unlisted selection/)
    assert.throws(() => summarize([{ ...receipt('96-stale-axiom'), mode: 'host_entry' }], rows), /wrong case-mode/)
    assert.equal(summarize([receipt('96-host-suffix')], rows).cases.find(item => item.record === 'C93').recordStatus, 'open')
})

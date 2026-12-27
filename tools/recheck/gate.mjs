import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { cases, modeIds, selections } from './cases.mjs'

const root = resolve(import.meta.dirname, '../..')
const antt = join(root, 'antt')
const recordPath = join(antt, 'docs/soundness-record.md')
const bySelection = new Map(selections.map(selection => [selection.id, selection]))
const assignedSelections = cases.flatMap(item => [
    ...item.modes.flatMap(mode => mode.selections),
    ...(item.supporting ?? [])
])

const check = (condition, message) => {
    if (!condition) throw new Error(message)
}

check(bySelection.size === selections.length, 'Duplicate selection id in P1 gate')
check(new Set(assignedSelections).size === assignedSelections.length, 'Selection belongs to more than one case or mode')
check(assignedSelections.length === selections.length && assignedSelections.every(id => bySelection.has(id)), 'Case-mode references an unknown or unassigned selection')
check(cases.length === 8 && cases.every(item => item.modes.length > 0), 'P1 record matrix is incomplete')
check(cases.every(item => item.modes.every(mode => modeIds.includes(mode.id))), 'P1 matrix uses an unknown mode')
check(cases.every(item => item.modes.every(mode => mode.selections.length || mode.pending)), 'Empty mode lacks a pending reason')

const sha256 = value => createHash('sha256').update(value).digest('hex')

export function parseLibtest(stdout, stderr, expectedName, exit, signal = null) {
    check(exit === 0 && !signal, 'Cargo test exited ' + (signal ?? exit))
    check(typeof expectedName === 'string' && expectedName.length > 0, 'Missing exact Rust test name')
    const output = stdout + '\n' + stderr
    check(!/\bINCONCLUSIVE\b/.test(output), 'Cargo output contains an inconclusive result')
    const suites = []
    let suite
    for (const line of output.split(/\r?\n/)) {
        const running = line.match(/^running (\d+) tests?$/)
        if (running) {
            check(!suite, 'A libtest suite ended without a summary')
            suite = { running: Number(running[1]), tests: [] }
            continue
        }
        const result = line.match(/^test ([^\s]+) \.\.\. (ok|ignored|FAILED)(?: \([^)]*\))?$/)
        if (result) {
            check(suite, 'A test result appeared outside a libtest suite')
            suite.tests.push({ name: result[1], status: result[2] })
            continue
        }
        const summary = line.match(/^test result: (ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out; finished in (.+)$/)
        if (!summary) continue
        check(suite, 'A libtest summary appeared without a test run')
        const [, verdict, passed, failed, ignored, measured, filtered] = summary
        const counts = {
            passed: Number(passed), failed: Number(failed), ignored: Number(ignored),
            measured: Number(measured), filtered: Number(filtered)
        }
        check(suite.tests.length === suite.running, 'Libtest omitted a selected test result')
        check(suite.tests.filter(item => item.status === 'ok').length === counts.passed &&
            suite.tests.filter(item => item.status === 'FAILED').length === counts.failed &&
            suite.tests.filter(item => item.status === 'ignored').length === counts.ignored,
        'Libtest summary counts do not match test results')
        check(counts.measured === 0, 'A benchmark result is not a Rust test result')
        suites.push({ verdict, counts, tests: suite.tests })
        suite = undefined
    }
    check(!suite, 'Libtest output ended without a complete summary')
    check(suites.length > 0, 'Cargo output has no complete libtest result')
    const tests = suites.flatMap(item => item.tests)
    check(new Set(tests.map(item => item.name)).size === tests.length, 'Duplicate test result')
    assert.deepStrictEqual(tests.map(item => item.name), [expectedName], 'Executed Rust test does not match the exact selection')
    check(suites.every(item => item.verdict === 'ok' && item.counts.failed === 0 && item.counts.ignored === 0),
        'Libtest summary reports a failure or ignored test')
    check(tests.every(item => item.status === 'ok'), 'Selected Rust test did not pass')
    return { suites, tests }
}

export function readSoundnessRows(text) {
    const rows = new Map()
    for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^\| (C\d+|E\d+) \|/)
        if (!match) continue
        const fields = line.split('|').slice(1, -1).map(field => field.trim())
        check(fields.length >= 5, 'Malformed soundness row ' + match[1])
        check(!rows.has(match[1]), 'Duplicate soundness row ' + match[1])
        rows.set(match[1], { classification: fields[3], status: fields.slice(4).join('|').trim(), line })
    }
    return rows
}

export function recordState(item, rows) {
    const row = rows.get(item.record)
    check(row, 'Missing soundness record ' + item.record)
    check(row.classification === 'F', item.record + ' no longer has F classification')
    const open = /\bopen\b/i.test(row.status)
    const linkedEvidence = /\[[^\]]+\]\((?:\.\.\/)?(?:crates|tools)\//.test(row.status)
    const requiredReferencesPresent = item.requiredReferences.every(reference => row.status.includes(reference))
    const accepted = !open && linkedEvidence && requiredReferencesPresent
    return {
        id: item.record,
        classification: row.classification,
        status: accepted ? 'accepted' : open ? 'open' : 'unverified',
        linkedEvidence,
        requiredReferencesPresent,
        sourceLine: row.line
    }
}

export function summarize(records, rows) {
    const recordMap = new Map(records.map(record => [record.selection, record]))
    check(recordMap.size === records.length, 'Duplicate selection receipt')
    for (const [id, record] of recordMap) {
        const selection = bySelection.get(id)
        check(selection, 'Unlisted selection receipt ' + id)
        check(record.issue === selection.issue && record.mode === selection.mode,
            'Selection receipt is attached to the wrong case-mode: ' + id)
    }
    const modeRows = cases.flatMap(item => {
        const soundness = recordState(item, rows)
        return item.modes.map(mode => {
            const evidence = mode.selections.map(id => recordMap.get(id))
            const failed = evidence.find(receipt => receipt?.testStatus === 'failed')
            const missing = mode.selections.filter((id, index) => !evidence[index] || evidence[index].testStatus !== 'passed')
            const status = failed ? 'blocked' : mode.selections.length > 0 && missing.length === 0 && !mode.pending ? 'passed' : 'pending'
            const pendingNotes = evidence.map(receipt => receipt?.note).filter(Boolean)
            return {
                issue: item.issue, record: item.record, recordStatus: soundness.status,
                mode: mode.id, status, selections: mode.selections, missing,
                pendingReason: status === 'pending' ? mode.pending ?? (pendingNotes.join('; ') || 'One or more exact test receipts are missing') : null
            }
        })
    })
    const caseRows = cases.map(item => {
        const soundness = recordState(item, rows)
        const modes = modeRows.filter(mode => mode.issue === item.issue)
        const supporting = (item.supporting ?? []).map(id => recordMap.get(id))
        const failed = modes.some(mode => mode.status === 'blocked') || supporting.some(receipt => receipt?.testStatus === 'failed')
        const allModesPassed = modes.length === item.modes.length && modes.every(mode => mode.status === 'passed')
        const allSupportingPassed = supporting.every(receipt => receipt?.testStatus === 'passed')
        return {
            issue: item.issue, record: item.record, recordStatus: soundness.status,
            soundness, modes: modes.map(mode => mode.mode),
            status: failed ? 'blocked' : soundness.status === 'accepted' && allModesPassed && allSupportingPassed ? 'complete' : 'pending',
            pendingModes: modes.filter(mode => mode.status !== 'passed').map(mode => mode.mode),
            pendingSupporting: (item.supporting ?? []).filter((id, index) => supporting[index]?.testStatus !== 'passed')
        }
    })
    const failedTests = records.filter(record => record.testStatus === 'failed').map(record => record.selection)
    const pendingModes = modeRows.filter(mode => mode.status !== 'passed')
    const status = failedTests.length ? 'blocked' : pendingModes.length || caseRows.some(item => item.status !== 'complete') ? 'pending' : 'passed'
    return {
        status,
        caseCount: cases.length,
        modeCount: modeRows.length,
        selectionCount: selections.length,
        passedSelections: records.filter(record => record.testStatus === 'passed').length,
        failedTests,
        pendingModes: pendingModes.map(mode => ({ issue: mode.issue, record: mode.record, mode: mode.mode, reason: mode.pendingReason })),
        cases: caseRows,
        modes: modeRows
    }
}

function run(command, args, cwd, timeout = 1800000) {
    const result = spawnSync(command, args, {
        cwd, env: { ...process.env, CARGO_TERM_COLOR: 'never' },
        encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024
    })
    return {
        command, args, cwd, exit: result.status, signal: result.signal,
        error: result.error?.message ?? null,
        stdout: result.stdout ?? '', stderr: result.stderr ?? ''
    }
}

function writeArtifact(out, name, content) {
    const path = join(out, name)
    writeFileSync(path, content, { flag: 'wx' })
    return { path, sha256: sha256(content) }
}

function exactRevision(expected) {
    check(/^[0-9a-f]{40,64}$/.test(expected), '--revision must be a full lower-case Git SHA')
    const result = run('git', ['rev-parse', '--verify', 'HEAD'], root)
    check(result.exit === 0 && !result.signal, 'Could not read the release checkout revision')
    const actual = result.stdout.trim()
    check(actual === expected, 'Release revision mismatch: expected ' + expected + ', found ' + actual)
    const tree = run('git', ['status', '--porcelain', '--untracked-files=all', '--', 'antt', 'tools/recheck'], root)
    check(tree.exit === 0 && !tree.signal && !tree.error && !tree.stdout, 'Changed P1 test inputs')
    return actual
}

function versions() {
    const cargo = run('cargo', ['--version'], antt)
    const rustc = run('rustc', ['--version'], antt)
    check(cargo.exit === 0 && /^cargo \S+/.test(cargo.stdout), 'Could not read Cargo version')
    check(rustc.exit === 0 && /^rustc \S+/.test(rustc.stdout), 'Could not read rustc version')
    return { node: process.version, cargo: cargo.stdout.trim(), rustc: rustc.stdout.trim() }
}

// An interrupted run leaves its revision, the last command and every finished test.
// Only report.json contains the gate verdict.
export function progressLog(out, metadata) {
    const file = join(out, 'progress.jsonl')
    writeFileSync(file, JSON.stringify({ event: 'start', ...metadata }) + '\n', { flag: 'wx' })
    return (event, item) => appendFileSync(file, JSON.stringify({ event, ...item }) + '\n')
}

export function execute({ out, revision }) {
    const releaseRevision = exactRevision(revision)
    const toolVersions = versions()
    const source = readFileSync(recordPath)
    const soundnessRecord = { path: recordPath, sha256: sha256(source) }
    const rows = readSoundnessRows(source.toString('utf8'))
    const log = progressLog(out, { releaseRevision, versions: toolVersions, soundnessRecord, selectionCount: selections.length })
    const receipts = []
    function record(receipt) {
        log('result', receipt)
        receipts.push(receipt)
    }
    for (const selection of selections) {
        if ((selection.platform === 'unix' && process.platform === 'win32') ||
            (selection.platform === 'linux' && process.platform !== 'linux')) {
            record({
                selection: selection.id, issue: selection.issue, mode: selection.mode, role: selection.role ?? 'required',
                testName: selection.filter, testStatus: 'failed',
                reason: selection.platform === 'linux' ? 'This fixture requires Linux' : 'This fixture requires a Unix filesystem',
                testPath: selection.testPath
            })
            continue
        }
        if (selection.requiresUnprivileged && process.getuid?.() === 0) {
            record({
                selection: selection.id, issue: selection.issue, mode: selection.mode, role: selection.role ?? 'required',
                testName: selection.filter, testStatus: 'failed',
                reason: 'This fixture must run as an unprivileged user to test an unreadable path', testPath: selection.testPath
            })
            continue
        }
        log('run', { selection: selection.id, command: ['cargo', ...selection.args], cwd: antt })
        // The first selection can spend more than 30 minutes building Rust.
        // Let the workflow time out the whole step. Killing Cargo alone
        // leaves rustc running when the next selection starts.
        const result = run('cargo', selection.args, antt, 0)
        const stdoutArtifact = writeArtifact(out, selection.id + '.out', result.stdout)
        const stderrArtifact = writeArtifact(out, selection.id + '.err', result.stderr)
        let testStatus = 'passed'
        let reason = null
        try {
            if (result.error) throw new Error(result.error)
            parseLibtest(result.stdout, result.stderr, selection.filter, result.exit, result.signal)
        } catch (error) {
            testStatus = 'failed'
            reason = error.message
        }
        record({
            selection: selection.id, issue: selection.issue, mode: selection.mode, role: selection.role ?? 'required',
            testName: selection.filter, testStatus, testPath: selection.testPath,
            command: ['cargo', ...selection.args], cwd: antt, exit: result.exit, signal: result.signal,
            reason, artifacts: [stdoutArtifact, stderrArtifact]
        })
    }
    exactRevision(releaseRevision)
    check(sha256(readFileSync(recordPath)) === soundnessRecord.sha256, 'The soundness record changed during the tests')
    const summary = summarize(receipts, rows)
    const report = {
        schema: 'antt-p1-rust-gate/v1',
        releaseRevision,
        soundnessRecord,
        versions: toolVersions,
        assumptions: [
            'Each Rust test checks its CLI or host result. The gate checks the test name and the complete libtest result.',
            'A case also needs a resolved F entry with links to the required checks in the soundness record.',
            'Unix permission fixtures reject root runs because their Rust tests can return early as inconclusive when chmod does not hide a path.'
        ],
        receipts,
        summary
    }
    writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
    return report
}

if (import.meta.main) {
    const { values } = parseArgs({ options: { out: { type: 'string' }, revision: { type: 'string' } } })
    try {
        check(values.out && values.revision, 'Use --out NEW_DIR --revision FULL_RELEASE_SHA from the repository root')
        const out = resolve(values.out)
        mkdirSync(out, { recursive: false })
        const report = execute({ out, revision: values.revision })
        console.log('P1 Rust gate ' + report.summary.status + ': ' + report.summary.passedSelections + '/' + report.summary.selectionCount + ' selections passed; ' + report.summary.pendingModes.length + ' modes pending')
        process.exitCode = report.summary.status === 'passed' ? 0 : report.summary.status === 'blocked' ? 1 : 2
    } catch (error) {
        console.error('P1 Rust gate blocked: ' + error.message)
        process.exitCode = 1
    }
}

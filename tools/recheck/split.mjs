import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { parseUnique } from '../tolk/src/json.ts'
import { applications, examples, statements } from './wasm.mjs'
import { digest, sha256 } from './read.mjs'

const fail = message => { throw new Error(message) }
const exact = (actual, expected, message) => assert.deepStrictEqual(actual, expected, message)

function readReport(path) {
    const report = parseUnique(readFileSync(path, 'utf8'))
    if (!report || typeof report !== 'object') fail('Missing split report at ' + path)
    return report
}

function verifySteps(report, group, pass, roots) {
    const byId = new Map(report.steps.map(step => [step.id, step]))
    if (byId.size !== report.steps.length) fail('Repeated process step id')
    const prefix = group + '-' + pass
    const required = ['antt-version', 'antt-core-version', group + '-build', group + '-run',
        group + '-prove', group + '-verify', group + '-fresh', prefix + '-export', prefix + '-hash', prefix + '-text']
    exact([...byId.keys()], required, 'Incomplete or unexpected process sequence')
    for (const step of report.steps) {
        const expected = step.id === group + '-run' && group === 'declined' ? 1 : 0
        if (step.expected !== expected || step.exit !== expected || step.signal !== null)
            fail('Failed or incomplete process step ' + step.id)
    }
    const limits = ['--step-limit', '1200000000', '--process-memory']
    const check = ['-j', '1', ...limits, '10GiB', 'src']
    const fresh = byId.get(group + '-fresh')
    const output = byId.get(prefix + '-export')
    exact(fresh.args, ['check', '--no-cache', ...check], 'Missing fresh check')
    exact(output.args, ['check', ...check], 'Unexpected export options')
    if (fresh.cache || !output.cache?.endsWith('/' + prefix + '-cache'))
        fail('Missing independent export directory')
    for (const step of [fresh, output]) exact(step.command, report.tools.antt.path, 'Different AnTT executable')
    const core = ['--kernel', 'both', '--allow-native-ext', 'nat,char,string', '-j', '1',
        ...limits, '12GiB', ...roots.flatMap(root => ['--show', root])]
    for (const kind of ['hash', 'text']) {
        const step = byId.get(prefix + '-' + kind)
        exact(step.command, report.tools['antt-core'].path, 'Different core executable')
        exact(step.args, [...core, ...(kind === 'hash' ? ['--hashes', '--root-hashes-v1'] : []), output.cache],
            'Incomplete kernel check for ' + step.id)
    }
}

function comparableTools(tools) {
    exact(Object.keys(tools).sort(), ['antt', 'antt-core', 'node'], 'Unexpected tool set')
    for (const [name, value] of Object.entries(tools)) {
        if (typeof value.version !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256))
            fail('Missing version or binary digest for ' + name)
    }
    return Object.fromEntries(Object.entries(tools).map(([name, value]) => [name, {
        version: value.version, sha256: value.sha256
    }]))
}

export function compareSplitReports(first, second, expected) {
    const { group, revision, harnessRevision, workers, attempts } = expected
    if (!['order', 'counter', 'declined'].includes(group)) fail('Unsupported split group')
    if (!/^[0-9a-f]{40}$/.test(revision)) fail('Invalid expected revision')
    if (!/^[0-9a-f]{40}$/.test(harnessRevision)) fail('Invalid expected harness revision')
    exact(workers?.length, 2, 'Expected two worker ids')
    exact(attempts?.length, 2, 'Expected two attempt ids')
    if (workers[0] === workers[1] || attempts[0] === attempts[1]) fail('Split runs must be independent')

    const names = statements(examples[group].scope).map(key => 'Application.' + key)
    const reports = [first, second]
    for (const [index, report] of reports.entries()) {
        const pass = index + 1
        if (report.status !== 'pass-complete' || report.release_eligible !== true) fail(`Pass ${pass} is absent, blocked, or incomplete`)
        exact(report.revision, revision, `Pass ${pass} revision changed`)
        exact(report.split, { protocol: 'application-proof-split-v1', group, pass,
            worker: workers[index], attempt: attempts[index], harnessRevision,
            archiveSha256: report.archiveSha256 }, `Pass ${pass} identity mismatch`)
        if (!/^[a-f0-9]{64}$/.test(report.archiveSha256)) fail(`Pass ${pass} has no archive SHA-256`)
        if (report.cache !== 'One check without a cache and one independent export of the emitted project')
            fail(`Pass ${pass} has unexpected cache protocol`)
        exact(Object.keys(report.checks), [group], `Pass ${pass} has unexpected claim coverage`)
        exact(Object.keys(report.applications), [group], `Pass ${pass} has unexpected generated applications`)
        if (typeof report.archiveInputs !== 'string' || !/^[a-f0-9]{64}$/.test(report.archiveInputs))
            fail(`Pass ${pass} has no archive inventory`)
        if (typeof report.claims !== 'string' || !/^[a-f0-9]{64}$/.test(report.claims))
            fail(`Pass ${pass} has no claims manifest digest`)
        exact(Object.keys(report.harness ?? {}).sort(), ['evidence.mjs', 'read.mjs', 'split.mjs', 'wasm.mjs'],
            `Pass ${pass} has unexpected harness files`)
        if (Object.values(report.harness).some(value => !/^[a-f0-9]{64}$/.test(value)))
            fail(`Pass ${pass} has no harness source digests`)
        const app = report.applications[group]
        exact(Object.keys(app.claim.roots), names, 'Unexpected application statements')
        exact(report.claims, expected.claims, 'Wrong application manifest')
        exact(app.claim, expected.claim, 'Statements differ from the reviewed manifest')
        exact(report.archiveSha256, expected.archiveSha256, 'Unexpected archive')
        exact(report.harness, expected.harness, 'Proof harness differs from the checkout')
        exact(Object.keys(app.claim.roots), report.checks[group].roots.map(root => root.name),
            `Pass ${pass} root set differs from its manifest`)
        if (!Number.isSafeInteger(app.claim.modules) || app.claim.modules < 1 ||
            app.claim.modules !== report.checks[group].moduleCount || !/^[a-f0-9]{64}$/.test(app.claim.sources))
            fail(`Pass ${pass} module count or source claim changed`)
        if (!/^[a-f0-9]{64}$/.test(app.sourceInventory) || !/^[a-f0-9]{64}$/.test(app.generatedProject) ||
            !/^[a-f0-9]{64}$/.test(app.certificate) || !/^[a-f0-9]{64}$/.test(app.build))
            fail(`Pass ${pass} lacks generated input digests`)
        const check = report.checks[group]
        if (!/^[a-f0-9]{64}$/.test(app.claim.closure) || check.closure !== app.claim.closure)
            fail(`Pass ${pass} checked a different dependency closure`)
        if (check.background.length !== 0 || check.roots.some(root => !/; axioms: none$/.test(root.assumptions)))
            fail(`Pass ${pass} contains an unapproved axiom`)
        if (check.kernels.length !== 2 || check.kernels[0].name !== 'new' || check.kernels[1].name !== 'proved')
            fail(`Pass ${pass} did not verify both kernels`)
        if (!Number.isSafeInteger(check.items) || check.items < 1 ||
            check.kernels.some(kernel => kernel.checked !== app.claim.modules) ||
            check.native.join(',') !== 'nat,char,string' || !/^[a-f0-9]{64}$/.test(check.hashes) ||
            !/^[a-f0-9]{64}$/.test(check.text) || !/^[a-f0-9]{64}$/.test(check.modules) ||
            !Number.isSafeInteger(check.moduleCount)) fail(`Pass ${pass} has incomplete kernel evidence`)
        if (!Number.isSafeInteger(app.sourceCount) || app.sourceCount < 1 ||
            check.source.modules !== app.sourceCount || !Number.isSafeInteger(check.source.declarations) ||
            check.source.declarations < 1) fail(`Pass ${pass} has incomplete source evidence`)
        for (const root of check.roots) {
            if (!Number.isSafeInteger(root.graph?.count) || root.graph.count < 1 ||
                !/^[a-f0-9]{64}$/.test(root.graph.digest) ||
                !root.assumptions.startsWith('-- it rests on ' + (root.graph.count - 1) + ' other item'))
                fail('Missing dependency graph for ' + root.name)
            if (root.hash !== app.claim.roots[root.name] || typeof root.text !== 'string' || root.text.length === 0)
                fail(`Pass ${pass} root evidence differs from its claim`)
        }
        verifySteps(report, group, pass, Object.keys(app.claim.roots))
    }

    exact(first.archiveInputs, second.archiveInputs, 'Release archive changed between passes')
    exact(first.archiveSha256, second.archiveSha256, 'Release archive bytes changed between passes')
    exact(first.claims, second.claims, 'Claims manifest changed between passes')
    exact(first.harness, second.harness, 'Harness source changed between passes')
    exact(comparableTools(first.tools), comparableTools(second.tools), 'Installed tool versions or binaries changed between passes')
    exact(first.applications[group], second.applications[group], 'Generated project, certificate, or source changed')
    exact(first.checks[group], second.checks[group], 'Kernel reports or exported module digests changed')
    return {
        status: 'passed', release_eligible: true, protocol: 'application-proof-split-v1', group, revision,
        harnessRevision, workers, attempts, claims: first.claims, archiveSha256: first.archiveSha256,
        archiveInputs: first.archiveInputs, harness: first.harness,
        tools: comparableTools(first.tools), application: first.applications[group], proof: first.checks[group]
    }
}

if (import.meta.main) {
    const { values } = parseArgs({ options: {
        first: { type: 'string' }, second: { type: 'string' }, group: { type: 'string' }, archive: { type: 'string' },
        revision: { type: 'string' }, 'harness-revision': { type: 'string' },
        worker1: { type: 'string' }, worker2: { type: 'string' },
        attempt1: { type: 'string' }, attempt2: { type: 'string' }, out: { type: 'string' }
    } })
    try {
        for (const key of ['first', 'second', 'group', 'revision', 'archive', 'harness-revision', 'worker1', 'worker2', 'attempt1', 'attempt2', 'out'])
            if (!values[key]) fail('Missing --' + key)
        const manifest = readFileSync(join(import.meta.dirname, 'applications.json'), 'utf8')
        const result = compareSplitReports(readReport(values.first), readReport(values.second), {
            archiveSha256: digest(values.archive), claims: sha256(manifest), claim: applications(manifest)[values.group],
            harness: Object.fromEntries(['evidence.mjs', 'read.mjs', 'wasm.mjs', 'split.mjs'].map(file =>
                [file, digest(join(import.meta.dirname, file))])),
            group: values.group, revision: values.revision, harnessRevision: values['harness-revision'],
            workers: [values.worker1, values.worker2], attempts: [values.attempt1, values.attempt2]
        })
        writeFileSync(values.out, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
    } catch (error) {
        console.error(error.message)
        process.exitCode = 1
    }
}

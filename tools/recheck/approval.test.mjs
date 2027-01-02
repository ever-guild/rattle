import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { authorize, review } from './approval.mjs'
import { exportsByTarget } from './native.mjs'
import { projects } from './run.mjs'
import { applications } from './wasm.mjs'
import { sha256 } from './read.mjs'

const dir = import.meta.dirname
const sources = readFileSync(dir + '/claims.json', 'utf8')
const examples = readFileSync(dir + '/applications.json', 'utf8')
const sourceClaims = JSON.parse(sources)
const appClaims = applications(examples)
const revision = 'a'.repeat(40)
const archive = 'b'.repeat(64)
const core = 'c'.repeat(64)
const inputInventory = 'd'.repeat(64)

function proofFor(claim, key) {
    const native = claim.native ?? ['nat', 'char', 'string']
    const background = claim.background ?? []
    return {
        native,
        background,
        copies: claim.copies ?? {},
        closure: claim.closure,
        items: 15, moduleCount: claim.modules,
        kernels: ['new', 'proved'].map(name => ({ name, checked: claim.modules ?? 1 })),
        hashes: 'e'.repeat(64),
        text: 'f'.repeat(64),
        roots: Object.entries(claim.roots).map(([name, hash]) => ({
            name,
            hash,
            text: 'synthetic checked statement',
            assumptions: '-- it rests on 0 other items; items that took an answer from native code: 0; axioms: none',
            graph: { count: 1, digest: sha256(key + ':' + name) }
        }))
    }
}

function makeReport(name, claims, names, { app = false, pair = false } = {}) {
    const report = {
        status: 'passed',
        release_eligible: true,
        revision,
        claims: sha256(app ? examples : sources),
        tools: Object.fromEntries((name === 'native'
            ? ['antt-core', 'bazel', 'node', 'rattle'] : ['antt', 'antt-core', 'node'])
            .map(tool => [tool, { path: '/installed/' + tool, sha256: core, version: '1' }])),
        checks: {},
        steps: []
    }
    const native = name === 'native'
    if (!app) report.prepared = sha256(name + ' sources')
    if (name === 'source') report.sourceArchive = sha256('source archive')
    const step = (id, tool, args, cwd, cache) => report.steps.push({
        id, command: '/installed/' + tool, args, cwd, cache, exit: 0, expected: 0, signal: null
    })
    if (native) {
        report.scope = 'release candidate'
        report.tools.rattle.version = revision
        report.buildInputs = sha256('native project')
        report.products = {
            compiler: core, program: sha256('program'), 'program.verdict': sha256('program'),
            'program.theorem': sha256('theorem'), 'rule/rule.contracts': sha256('contracts'),
            'rule/rule.typing': sha256('typing'), 'rule/rule.theorem': sha256('rule')
        }
        for (const pass of [1, 2]) {
            const dir = '/scratch/' + pass
            step('build-' + pass, 'bazel', ['--batch', '--output_base=' + dir + '/output', '--ignore_all_rc_files',
                'build', '--define=checked=off', '--jobs=2', '--local_resources=memory=8192',
                '--lockfile_mode=error', '--noshow_progress', '//:program', '//rule:rule'], dir + '/project', dir + '/cache')
        }
    }
    if (app) report.archiveInputs = inputInventory
    if (pair) Object.assign(report, {
        protocol: 'application-proof-split-v1',
        archiveSha256: archive,
        harnessRevision: revision,
        group: name
    })

    for (const rootName of names) {
        const claim = claims[rootName]
        const evidence = proofFor(claim, rootName)
        if (app) evidence.modules = sha256('export ' + rootName)
        if (name === 'source') evidence.source = { modules: 1, declarations: 2 }
        const application = {
            claim, sourceCount: 2, sourceInventory: sha256('files ' + rootName),
            generatedProject: sha256('project ' + rootName),
            certificate: sha256('certificate ' + rootName), build: sha256('build ' + rootName)
        }
        if (pair) {
            report.application = application
            report.proof = evidence
        } else {
            report.checks[rootName] = evidence
            if (app) report.applications ??= {}
            if (app) report.applications[rootName] = application
        }
        if (pair) continue
        const jobs = app ? '1' : '2'
        const limits = ['--step-limit', '1200000000', '--process-memory']
        const check = ['-j', jobs, ...(app ? [...limits, '10GiB', 'src'] : native ? [] : [projects[rootName][1]])]
        const args = ['--kernel', 'both', '--allow-native-ext', evidence.native.join(','), '-j', jobs]
        if (app) args.push(...limits, '12GiB')
        if (claim.background) args.push('--allow-axioms', claim.background.join(','))
        for (const name of Object.keys(claim.roots)) args.push('--show', name)
        const src = '/project/' + rootName
        if (!native) step(rootName + '-fresh', 'antt', ['check', '--no-cache', ...check], src)
        for (const pass of [1, 2]) {
            const id = rootName + '-' + pass
            const cache = '/outputs/' + id + '-cache'
            if (!native) step(id + '-export', 'antt', ['check', ...check], src, cache)
            const dirs = native ? exportsByTarget[rootName] : [cache]
            const cwd = native ? '/scratch/' + pass + '/project/bazel-bin' : src
            step(id + '-hash', 'antt-core', [...args, '--hashes', '--root-hashes-v1', ...dirs], cwd)
            step(id + '-text', 'antt-core', [...args, ...dirs], cwd)
        }
    }
    return report
}

function fixture() {
    const reports = {}
    const sourceNames = Object.keys(sourceClaims).filter(name => !['rule', 'program'].includes(name))
    const nativeNames = ['rule', 'program']
    reports.source = makeReport('source', sourceClaims, sourceNames)
    reports.native = makeReport('native', sourceClaims, nativeNames)
    for (const name of ['entry', 'credit', 'seconds', 'sequence', 'echo'])
        reports[name] = makeReport(name, appClaims, [name], { app: true })
    reports.fare = makeReport('fare', appClaims, ['tickets', 'tickets35'], { app: true })
    for (const name of ['order', 'declined', 'counter'])
        reports[name] = makeReport(name, appClaims, [name], { app: true, pair: true })
    const reviewed = review(reports, { revision, archive, sources, examples })
    return { reports, reviewed }
}

test('requires a separate maintainer approval of the reviewed reference digest', () => {
    const { reviewed } = fixture()
    assert.throws(() => authorize(reviewed, undefined), /maintainer must approve/)
    assert.throws(() => authorize(reviewed, '0'.repeat(64)), /dependencies differ/)
    assert.doesNotThrow(() => authorize(reviewed, reviewed.digest))
})

test('binds the reference to the exact candidate and both kernel reports', () => {
    const { reports, reviewed } = fixture()
    for (const change of [
        values => { values.archive = '9'.repeat(64) },
        values => { values.revision = '1'.repeat(40) },
        values => { values.tool = 'f'.repeat(64) },
        values => { values.inputs = '2'.repeat(64) },
        values => { values.raw = '3'.repeat(64) }
    ]) {
        const v = { revision, archive, inputs: inputInventory, tool: core, raw: reports.order.proof.hashes }
        change(v)
        const records = structuredClone(reports)
        for (const report of Object.values(records)) {
            report.revision = v.revision
            if (report.tools.rattle) report.tools.rattle.version = v.revision
            report.tools['antt-core'].sha256 = v.tool
            if (report.archiveSha256) report.archiveSha256 = v.archive
            if (report.archiveInputs) report.archiveInputs = v.inputs
            if (report.harnessRevision) report.harnessRevision = v.revision
        }
        records.order.proof.hashes = v.raw
        const current = review(records, { revision: v.revision, archive: v.archive, sources, examples })
        assert.throws(() => authorize(current, reviewed.digest), /dependencies differ/)
    }
})

test('rejects stale revision, wrong archive and different core binary', () => {
    for (const mutate of [
        reports => { reports.credit.revision = '9'.repeat(40) },
        reports => { reports.order.archiveSha256 = '9'.repeat(64) },
        reports => { reports.counter.tools['antt-core'].sha256 = '9'.repeat(64) }
    ]) {
        const { reports } = fixture()
        mutate(reports)
        assert.throws(() => review(reports, { revision, archive, sources, examples }))
    }
})

test('rejects application module and profile drift, kernel disagreement and graph alias changes at approval', () => {
    const { reports } = fixture()
    const app = structuredClone(reports.entry)
    app.applications.entry.claim.modules += 1
    assert.throws(() => review({ ...reports, entry: app }, { revision, archive, sources, examples }))

    const profile = structuredClone(reports.source)
    profile.checks.tvm.native.push('char')
    assert.throws(() => review({ ...reports, source: profile }, { revision, archive, sources, examples }))

    const kernels = structuredClone(reports.credit)
    kernels.checks.credit.kernels[1].checked += 1
    assert.throws(() => review({ ...reports, credit: kernels }, { revision, archive, sources, examples }), /Incomplete evidence/)

    const kernelMode = structuredClone(reports.entry)
    kernelMode.steps.find(step => step.id === 'entry-1-hash').args[1] = 'new'
    assert.throws(() => review({ ...reports, entry: kernelMode }, { revision, archive, sources, examples }))

    const graph = structuredClone(reports.order)
    graph.proof.roots[0].graph.digest = '9'.repeat(64)
    const altered = review({ ...reports, order: graph }, { revision, archive, sources, examples })
    assert.equal(altered.baseline.profiles.order.roots[0].hash, reports.order.proof.roots[0].hash)
    assert.notEqual(altered.digest, review(reports, { revision, archive, sources, examples }).digest)
    assert.throws(() => authorize(altered, review(reports, { revision, archive, sources, examples }).digest), /dependencies differ/)
})

test('checks both exports, tool inputs and the native and axiom profile for each root', () => {
    const { reports } = fixture()
    for (const [group, id, change] of [
        ['source', 'tvm-fresh', step => { step.args.splice(1, 1) }],
        ['source', 'tvm-1-hash', step => { step.args[3] = 'nat,char' }],
        ['source', 'tvm-2-text', step => { step.args[7] = 'Another.claim' }],
        ['entry', 'entry-2-export', step => { step.cache = '/outputs/entry-1-cache' }],
        ['fare', 'tickets35-2-hash', step => { step.args.pop() }],
        ['credit', 'credit-1-text', step => { step.args.push('--interfaces') }],
        ['native', 'build-2', step => { step.cache = '/scratch/1/cache' }],
        ['native', 'build-2', step => { step.args[1] = '--output_base=/scratch/1/output' }],
        ['native', 'build-2', step => { step.args.splice(-2, 0, '--define=checked=on') }],
        ['source', 'tvm-2-export', step => { step.cache = '/outputs/extra/../tvm-2-cache' }],
        ['native', 'program-2-text', step => { step.cwd = '/scratch/1/project/bazel-bin' }],
        ['native', 'rule-1-hash', step => { step.args[7] += ',Example.extra' }]
    ]) {
        const changed = structuredClone(reports[group])
        change(changed.steps.find(step => step.id === id))
        assert.throws(() => review({ ...reports, [group]: changed }, { revision, archive, sources, examples }), id)
    }
})

test('binds native artifacts, generated projects and exported modules to the approved digest', () => {
    const { reports, reviewed } = fixture()
    for (const change of [
        values => { values.native.buildInputs = sha256('new build') },
        values => { values.native.products['rule/rule.theorem'] = sha256('new theorem') },
        values => { values.source.sourceArchive = sha256('new archive') },
        values => { values.source.checks.tvm.source.declarations++ },
        values => { values.order.application.certificate = sha256('new certificate') },
        values => { values.fare.applications.tickets35.build = sha256('new build report') },
        values => { values.echo.checks.echo.modules = sha256('different export') },
        values => { values.entry.applications.entry.generatedProject = sha256('different project') }
    ]) {
        const records = structuredClone(reports)
        change(records)
        const current = review(records, { revision, archive, sources, examples })
        assert.throws(() => authorize(current, reviewed.digest), /dependencies differ/)
    }
})

test('rejects incomplete inventories and a native build that used another compiler', () => {
    const { reports } = fixture()
    for (const change of [
        values => { delete values.native.products['rule/rule.typing'] },
        values => { values.native.products.compiler = sha256('other compiler') },
        values => { values.native.products.program = sha256('unverified') },
        values => { delete values.native.prepared },
        values => { values.native.scope = 'installed release' },
        values => { delete values.source.checks.tvm.source },
        values => { values.entry.applications.entry.sourceCount = 0 },
        values => { delete values.fare.applications.tickets35.sourceInventory },
        values => { delete values.entry.checks.entry.modules },
        values => { delete values.counter.application.build }
    ]) {
        const records = structuredClone(reports)
        change(records)
        assert.throws(() => review(records, { revision, archive, sources, examples }))
    }
})

test('rejects axioms, a missing hash or text pass, and development flags', () => {
    for (const mutate of [
        reports => { reports.seconds.checks.seconds.roots[0].assumptions =
            '-- it rests on 0 other items; items that took an answer from native code: 0; axioms: Prim.Axiom.ac' },
        reports => { reports.entry.steps = reports.entry.steps.filter(step => step.id !== 'entry-2-text') },
        reports => { reports.credit.steps[0].args.push('--dev-axioms') },
        reports => { delete reports.native.release_eligible },
        reports => { reports.order.release_eligible = false },
        reports => { reports.entry.checks.entry.kernels.forEach(k => { k.checked-- }) },
        reports => { reports.counter.proof.moduleCount-- }
    ]) {
        const { reports } = fixture()
        mutate(reports)
        assert.throws(() => review(reports, { revision, archive, sources, examples }))
    }
})

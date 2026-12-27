import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { parseArgs } from 'node:util'
import { parseUnique } from '../tolk/src/json.ts'
import { exportsByTarget } from './native.mjs'
import { profiles } from './profiles.mjs'
import { projects } from './run.mjs'
import { digest, requireCheck, sha256 } from './read.mjs'
import { applications } from './wasm.mjs'

const read = file => readFileSync(file, 'utf8')
const sum = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const same = assert.deepStrictEqual
const positive = n => Number.isSafeInteger(n) && n > 0
const directory = path => typeof path === 'string' && isAbsolute(path) && normalize(path) === path
const groups = {
    entry: ['entry'], fare: ['tickets', 'tickets35'], credit: ['credit'],
    seconds: ['seconds'], sequence: ['sequence'], echo: ['echo']
}
const pairs = ['order', 'declined', 'counter']

// The same release, tools and proof inputs must give the same reference.
// Leave only runner paths, timing and job identities in the individual reports.
function reference(name, claim, proof) {
    const native = claim.native ?? ['nat', 'char', 'string']
    const background = claim.background ?? []
    same(proof.native, native, 'Different native profile for ' + name)
    same(proof.background, background, 'Different background axioms for ' + name)
    same(proof.copies ?? {}, claim.copies ?? {}, 'Different repeated inputs for ' + name)
    same(proof.closure, claim.closure, 'Different statements or dependencies for ' + name)
    same(proof.kernels.map(k => k.name), ['new', 'proved'], 'Incomplete kernel checks for ' + name)
    requireCheck(proof.kernels.every(k => Number.isSafeInteger(k.checked) && k.checked > 0) &&
        proof.kernels[0].checked === proof.kernels[1].checked && sum(proof.hashes) && sum(proof.text),
        'Incomplete evidence for ' + name)
    if (claim.modules !== undefined) {
        same(proof.moduleCount, claim.modules, 'Incomplete export for ' + name)
        same(proof.kernels[0].checked, claim.modules, 'Incomplete kernel coverage for ' + name)
    }
    requireCheck(Number.isSafeInteger(proof.items) && proof.items > 0, 'Missing checked item count for ' + name)
    same(proof.roots.map(r => r.name), Object.keys(claim.roots), 'Unexpected roots for ' + name)
    const roots = proof.roots.map(root => {
        const { name, hash, graph, assumptions } = root
        const matched = assumptions.match(/^-- it rests on (\d+) other items?; items that took an answer from native code: (\d+); axioms: none$/)
        requireCheck(matched && hash === claim.roots[name] && typeof root.text === 'string' && root.text.length > 0 &&
            sum(graph?.digest) && Number.isSafeInteger(graph.count) && graph.count === Number(matched[1]) + 1,
            'Incomplete dependency graph or unapproved assumption for ' + name)
        return { name, hash, statement: root.text, graph: { count: graph.count, digest: graph.digest },
            nativeAnswers: Number(matched[2]) }
    })
    return {
        native, background, copies: proof.copies ?? {}, closure: proof.closure,
        modules: proof.kernels[0].checked, items: proof.items, hashes: proof.hashes, text: proof.text, roots
    }
}

function applicationInputs(name, application, proof) {
    const { sourceInventory, sourceCount, generatedProject, certificate, build } = application
    const { modules, moduleCount } = proof
    requireCheck([sourceInventory, generatedProject, certificate, build, modules].every(sum) &&
        positive(sourceCount) && sourceCount <= moduleCount, 'Missing generated inputs for ' + name)
    return { sourceInventory, sourceCount, generatedProject, certificate, build, modules }
}

function projectInputs(source, native) {
    const { sourceArchive, prepared } = source
    const { buildInputs, products } = native
    requireCheck([sourceArchive, prepared, native.prepared, buildInputs].every(sum),
        'Missing project or native build inputs')
    const artifacts = ['program', 'program.theorem', 'program.verdict',
        'rule/rule.contracts', 'rule/rule.typing', 'rule/rule.theorem', 'compiler']
    same(Object.keys(products).sort(), artifacts.sort(), 'Unexpected native build outputs')
    requireCheck(Object.values(products).every(sum) && products.program === products['program.verdict'] &&
        products.compiler === native.tools.rattle.sha256, 'Different compiler or unverified program')
    return { sourceArchive, prepared, native: native.prepared, buildInputs, products }
}

function toolsFor(group, report) {
    const tools = group === 'native' ? ['antt-core', 'bazel', 'node', 'rattle'] : ['antt', 'antt-core', 'node']
    same(Object.keys(report.tools).sort(), tools, 'Unexpected tools for ' + group)
    return Object.fromEntries(tools.map(name => {
        const { sha256, version } = report.tools[name]
        requireCheck(sum(sha256) && typeof version === 'string' && version.length > 0,
            'Incomplete tool identity for ' + name)
        return [name, { sha256, version }]
    }))
}

// Compare the command lines as well as the reported conclusions. A checked
// root in one cache must not stand in for the second, independent export.
function verifyRuns(report, group, name, claim) {
    const native = group === 'native'
    const app = !native && group !== 'source'
    const steps = new Map(report.steps.map(step => [step.id, step]))
    same(steps.size, report.steps.length, 'Repeated step in ' + group)
    const get = (id, tool) => {
        const step = steps.get(id)
        requireCheck(step && step.command === report.tools[tool].path && step.exit === 0 &&
            step.expected === 0 && step.signal === null, 'Missing or failed ' + id)
        return step
    }
    const jobs = app ? '1' : '2'
    const limits = app ? ['--step-limit', '1200000000', '--process-memory'] : []
    const check = ['-j', jobs, ...(app ? [...limits, '10GiB', 'src'] : native ? [] : [projects[name][1]])]
    const core = ['--kernel', 'both', '--allow-native-ext', (claim.native ?? ['nat', 'char', 'string']).join(','),
        '-j', jobs, ...(app ? [...limits, '12GiB'] : [])]
    if (claim.background) core.push('--allow-axioms', claim.background.join(','))
    for (const root of Object.keys(claim.roots)) core.push('--show', root)
    const fresh = native ? undefined : get(name + '-fresh', 'antt')
    if (fresh) {
        same(fresh.args, ['check', '--no-cache', ...check], 'Missing fresh check for ' + name)
        requireCheck(!fresh.cache, 'Unexpected cache for ' + name)
    }
    const caches = new Set()
    for (const pass of [1, 2]) {
        const id = name + '-' + pass
        const output = native ? get('build-' + pass, 'bazel') : get(id + '-export', 'antt')
        requireCheck(directory(output.cwd) && directory(output.cache) && !caches.has(output.cache),
            'Missing independent export for ' + id)
        caches.add(output.cache)
        if (native) {
            const dir = dirname(output.cwd)
            same(output.cwd, join(dir, 'project'), 'Different native project for ' + id)
            same(output.cache, join(dir, 'cache'), 'Different native cache for ' + id)
            same(output.args, ['--batch', '--output_base=' + join(dir, 'output'), '--ignore_all_rc_files',
                'build', '--define=checked=off', '--jobs=' + jobs, '--local_resources=memory=8192',
                '--lockfile_mode=error', '--noshow_progress',
                ...(output.args.includes('--repository_disable_download') ? ['--repository_disable_download'] : []),
                '//:program', '//rule:rule'], 'Different proof build for ' + id)
        } else {
            same(output.args, ['check', ...check], 'Different export options for ' + id)
            same(output.cwd, fresh.cwd, 'Different project for ' + id)
            requireCheck(output.cache.endsWith('/' + id + '-cache'), 'Wrong export directory for ' + id)
        }
        const inputs = native ? exportsByTarget[name] : [output.cache]
        for (const kind of ['hash', 'text']) {
            const step = get(id + '-' + kind, 'antt-core')
            if (native) same(step.cwd, join(output.cwd, 'bazel-bin'), 'Different Bazel outputs for ' + id)
            same(step.args, [...core, ...(kind === 'hash' ? ['--hashes', '--root-hashes-v1'] : []), ...inputs],
                'Unexpected kernel inputs for ' + step.id)
        }
    }
}

export function review(reports, { revision, archive, sources, examples }) {
    requireCheck(/^[0-9a-f]{40}$/.test(revision) && sum(archive), 'Missing release identity')
    const libraries = profiles(sources)
    const apps = applications(examples)
    const expected = {
        source: Object.keys(libraries).filter(name => !['rule', 'program'].includes(name)),
        native: ['rule', 'program'], ...groups, ...Object.fromEntries(pairs.map(name => [name, [name]]))
    }
    same(Object.keys(reports).sort(), Object.keys(expected).sort(), 'Missing or unexpected reports')
    const core = reports.source.tools['antt-core'].sha256
    const inputs = reports.order.archiveInputs
    requireCheck(sum(core) && sum(inputs), 'Missing tool or archive inventory')
    const inventory = projectInputs(reports.source, reports.native)
    const approved = {}
    const tools = {}
    for (const [group, names] of Object.entries(expected)) {
        const app = group !== 'source' && group !== 'native'
        const report = reports[group]
        requireCheck(report.status === 'passed' && report.revision === revision && report.release_eligible === true,
            'Incomplete, development or stale result for ' + group)
        const set = toolsFor(group, report)
        if (group === 'native') {
            same(report.scope, 'release candidate', 'Expected a candidate build')
            same(set.rattle.version, revision, 'Different release compiler')
        }
        const source = app ? 'wasm' : group
        if (tools[source]) same(tools[source], set, 'Different tools for ' + group)
        else tools[source] = set
        same(report.tools['antt-core'].sha256, core, 'Different kernel binary for ' + group)
        same(report.claims, sha256(app ? examples : sources), 'Different manifest for ' + group)
        if (app) same(report.archiveInputs, inputs, 'Different WASM archive contents for ' + group)
        const pair = pairs.includes(group)
        if (pair) {
            same(report.protocol, 'application-proof-split-v1')
            same(report.archiveSha256, archive, 'Different WASM archive for ' + group)
            same(report.harnessRevision, revision)
            same(report.group, group)
        } else {
            same(Object.keys(report.checks).sort(), [...names].sort(), 'Different coverage for ' + group)
            requireCheck(report.steps.every(step => step.signal === null && step.exit === step.expected &&
                !step.args.includes('--dev-axioms')), 'Incomplete or development check for ' + group)
        }
        for (const name of names) {
            const claim = app ? apps[name] : libraries[name]
            const proof = pair ? report.proof : report.checks[name]
            if (!pair) verifyRuns(report, group, name, claim)
            const item = reference(name, claim, proof)
            if (app) {
                const application = pair ? report.application : report.applications[name]
                same(application.claim, claim)
                item.application = applicationInputs(name, application, proof)
            } else if (group === 'source') {
                const { modules, declarations } = proof.source
                requireCheck(positive(modules) && positive(declarations), 'Incomplete source check for ' + name)
                item.source = { modules, declarations }
            }
            approved[name] = item
        }
    }
    const baseline = {
        format: 'rattle-release-proofs-v1', revision, archive, inputs, tools, kernels: ['new', 'proved'], plugins: [],
        sources: sha256(sources), examples: sha256(examples), inventory, profiles: approved
    }
    return { baseline, digest: sha256(JSON.stringify(baseline)) }
}

export function authorize(candidate, approved) {
    requireCheck(sum(approved), 'A maintainer must approve the reference outside the release build')
    requireCheck(approved === candidate.digest && approved === sha256(JSON.stringify(candidate.baseline)),
        'Release proof dependencies differ from the approved reference')
}

if (import.meta.main) {
    const { values } = parseArgs({ options: Object.fromEntries(
        ['revision', 'archive', 'attempt', 'out'].map(name => [name, { type: 'string' }])) })
    requireCheck(/^[1-9]\d*$/.test(values.attempt), 'Missing workflow attempt')
    const reports = {}
    const load = (name, path) => { reports[name] = parseUnique(read(path)) }
    for (const name of ['source', 'native']) load(name, join('proof-review', name, 'report.json'))
    for (const name of Object.keys(groups)) load(name, join('passes', 'wasm-pass-' + values.attempt + '-' + name + '-0', 'report.json'))
    for (const name of pairs) load(name, join('pairs', name + '.json'))
    const candidate = review(reports, {
        revision: values.revision, archive: digest(values.archive),
        sources: read(join(import.meta.dirname, 'claims.json')), examples: read(join(import.meta.dirname, 'applications.json'))
    })
    writeFileSync(values.out, JSON.stringify(candidate, null, 2) + '\n', { flag: 'wx' })
    authorize(candidate, process.env.RATTLE_PROOF_BASELINE_SHA256)
    console.log('Verified the approved release proof reference ' + candidate.digest)
}

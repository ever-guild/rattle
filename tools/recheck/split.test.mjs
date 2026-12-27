import assert from 'node:assert/strict'
import test from 'node:test'
import { compareSplitReports } from './split.mjs'

const hash = value => String(value).repeat(64).slice(0, 64)

function makeReport(group, pass, worker, attempt) {
    const names = ['Application.receipt', 'Application.source', 'Application.target']
    const cache = '/work/' + group + '-' + pass + '-cache'
    const limits = ['--step-limit', '1200000000', '--process-memory']
    const options = ['-j', '1', ...limits, '10GiB', 'src']
    const core = ['--kernel', 'both', '--allow-native-ext', 'nat,char,string', '-j', '1',
        ...limits, '12GiB', ...names.flatMap(name => ['--show', name])]
    const check = {
        kernels: [{ name: 'new', checked: 5 }, { name: 'proved', checked: 5 }],
        items: 5,
        roots: names.map(name => ({
            name, hash: hash('a'), text: name + ' : Prop', graph: { count: 5, digest: hash('7') },
            assumptions: '-- it rests on 4 other items; items that took an answer from native code: 1; axioms: none'
        })),
        native: ['nat', 'char', 'string'], background: [], hashes: hash('b'), text: hash('c'),
        modules: hash('d'), closure: hash('5'), moduleCount: 5, source: { modules: 3, declarations: 6 }
    }
    const app = {
        claim: { roots: Object.fromEntries(names.map(name => [name, hash('a')])), modules: 5, sources: hash('e'), closure: hash('5') },
        sourceInventory: hash('f'), sourceCount: 3, generatedProject: hash('a'),
        certificate: hash('b'), build: hash('c')
    }
    const ids = ['antt-version', 'antt-core-version', `${group}-build`, `${group}-run`,
        `${group}-prove`, `${group}-verify`, `${group}-fresh`, `${group}-${pass}-export`,
        `${group}-${pass}-hash`, `${group}-${pass}-text`]
    const steps = ids.map(id => ({
        id, expected: id === `${group}-run` && group === 'declined' ? 1 : 0,
        exit: id === `${group}-run` && group === 'declined' ? 1 : 0, signal: null,
        command: '/worker-' + pass + (id.endsWith('-hash') || id.endsWith('-text') ? '/antt-core' : '/antt'),
        cache: id.endsWith('-export') ? cache : undefined,
        args: id.endsWith('-fresh') ? ['check', '--no-cache', ...options]
            : id.endsWith('-export') ? ['check', ...options]
                : id.endsWith('-hash') ? [...core, '--hashes', '--root-hashes-v1', cache]
                    : id.endsWith('-text') ? [...core, cache] : []
    }))
    return {
        status: 'pass-complete', release_eligible: true, revision: '1'.repeat(40), split: {
            protocol: 'application-proof-split-v1', group, pass, worker, attempt,
            harnessRevision: '2'.repeat(40), archiveSha256: hash('9')
        }, cache: 'One check without a cache and one independent export of the emitted project',
        archiveSha256: hash('9'), archiveInputs: hash('a'), claims: hash('b'),
        harness: {
            'evidence.mjs': hash('1'), 'read.mjs': hash('2'),
            'split.mjs': hash('3'), 'wasm.mjs': hash('4')
        },
        tools: {
            node: { path: '/usr/bin/node', version: 'v24', sha256: hash('1') },
            antt: { path: `/worker-${pass}/antt`, version: 'antt 1', sha256: hash('c') },
            'antt-core': { path: `/worker-${pass}/antt-core`, version: 'antt-core 1', sha256: hash('d') }
        },
        checks: { [group]: check }, applications: { [group]: app }, steps
    }
}

const reviewed = makeReport('order', 1, 'worker-a', 'run-a')
const expected = {
    archiveSha256: reviewed.archiveSha256, claims: reviewed.claims, claim: reviewed.applications.order.claim,
    harness: reviewed.harness,
    group: 'order', revision: '1'.repeat(40), harnessRevision: '2'.repeat(40),
    workers: ['worker-a', 'worker-b'], attempts: ['run-a', 'run-b']
}

test('accepts two complete independent passes with identical proof evidence', () => {
    const result = compareSplitReports(makeReport('order', 1, 'worker-a', 'run-a'),
        makeReport('order', 2, 'worker-b', 'run-b'), expected)
    assert.equal(result.status, 'passed')
    assert.equal(result.group, 'order')
})

test('refuses missing, incomplete, drifted, nonindependent, or axiom-bearing passes', () => {
    const first = makeReport('order', 1, 'worker-a', 'run-a')
    const second = makeReport('order', 2, 'worker-b', 'run-b')
    for (const mutate of [
        report => { report.status = 'blocked' },
        report => { report.release_eligible = false },
        report => { delete report.release_eligible },
        report => { report.checks.order.kernels[0].checked-- },
        report => { report.checks.order.source.modules-- },
        report => { report.steps.find(step => step.id === 'order-2-text').args.pop() },
        report => { report.steps.find(step => step.id === 'order-2-export').cache = '/work/order-1-cache' },
        report => { report.steps.find(step => step.id === 'order-2-hash').args.splice(8, 0, '--allow-axioms', 'Unexpected') },
        report => { report.steps.find(step => step.id === 'order-2-text').exit = 1 },
        report => { report.archiveInputs = hash('z') },
        report => { report.archiveSha256 = hash('z') },
        report => { report.revision = '2'.repeat(40) },
        report => { report.harness['wasm.mjs'] = hash('z') },
        report => { report.split.worker = 'worker-a' },
        report => { report.split.attempt = 'run-a' },
        report => { report.checks.order.background = ['trusted'] },
        report => { report.checks.order.roots[0].assumptions = 'axioms: unsafe' },
        report => { report.checks.order.modules = hash('z') },
        report => { delete report.checks.order.roots[1].graph },
        report => { report.checks.order.roots[1].graph.count-- },
        report => { report.checks.order.roots[1].graph.digest = hash('9') },
        report => { report.applications.order.certificate = hash('z') },
        report => { report.steps.find(step => step.id === 'order-2-hash').args[1] = 'new' }
    ]) {
        const bad = structuredClone(second)
        mutate(bad)
        assert.throws(() => compareSplitReports(first, bad, expected))
    }
})

test('two matching reports still have to match the reviewed statements and binaries', () => {
    const passes = [makeReport('order', 1, 'worker-a', 'run-a'), makeReport('order', 2, 'worker-b', 'run-b')]
    for (const change of [
        { archiveSha256: hash('2') }, { claims: hash('e') }, { harness: {} },
        { claim: { ...expected.claim, modules: 1 } }, { claim: { ...expected.claim, roots: {} } }
    ]) assert.throws(() => compareSplitReports(...passes, { ...expected, ...change }))
})

test('reject the same unreviewed dependency change in both exports', () => {
    const a = makeReport('order', 1, 'worker-a', 'run-a')
    const b = makeReport('order', 2, 'worker-b', 'run-b')
    a.checks.order.closure = b.checks.order.closure = hash('6')
    assert.throws(() => compareSplitReports(a, b, expected), /different dependency closure/)
})

test('declined run permits only its specified user-abort exit', () => {
    const a = makeReport('declined', 1, 'worker-a', 'run-a')
    const b = makeReport('declined', 2, 'worker-b', 'run-b')
    const result = compareSplitReports(a, b, { ...expected, group: 'declined' })
    assert.equal(result.status, 'passed')
    b.steps.find(step => step.id === 'declined-run').exit = 0
    assert.throws(() => compareSplitReports(a, b, { ...expected, group: 'declined' }), /Failed or incomplete/)
})

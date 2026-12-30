import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { buildTerm } from '../wasm/proofs/artifact.mjs'
import { applicationHash, checkBuild, checkProject, generatedProjectHash, examples, statements, applications, exportFiles } from './wasm.mjs'
import { sha256 } from './read.mjs'
import { inventory } from './evidence.mjs'

test('The kernels count modules and the comparison includes their declaration records', () => {
    const cache = mkdtempSync(join(tmpdir(), 'recheck-exports-'))
    try {
        for (const dir of ['long', 'records']) mkdirSync(join(cache, dir))
        writeFileSync(join(cache, 'Lib.oantt'), 'library')
        writeFileSync(join(cache, 'long', 'Proof.oantt'), 'proof')
        writeFileSync(join(cache, 'judged'), 'local record')
        const record = join(cache, 'records', 'Proof.decls.oantt')
        writeFileSync(record, 'declarations')
        const first = exportFiles(cache)
        const modules = inventory(cache, true)
        assert.equal(modules.count, 2)
        assert.equal(first.count, 3)
        writeFileSync(join(cache, 'judged'), 'another local record')
        assert.deepEqual(exportFiles(cache), first)
        writeFileSync(record, 'changed')
        assert.deepEqual(inventory(cache, true), modules)
        assert.notEqual(exportFiles(cache).hash, first.hash)
    } finally { rmSync(cache, { recursive: true, force: true }) }
})

const digest = text => sha256(Buffer.from(text))
const scopes = Object.fromEntries(Object.entries(examples).map(([name, value]) => [name, value.scope]))
const mountPaths = {
    RattleWasmOutput: 'tools/wasm/proofs/output',
    wasm: 'tools/wasm/proofs',
    RattleWasm: 'tools/wasm/proofs/core',
    native: 'antt/lib/native',
    std: 'antt/lib'
}
for (const name of ['Denotation', 'Ieee', 'Integers', 'Language', 'Machine', 'Memory', 'Trees'])
    mountPaths['Rattle' + name] = 'rattle/logic/semantics/' + name.toLowerCase()
for (const name of ['Language', 'Machine'])
    mountPaths['Rattle' + name + 'Tests'] = mountPaths['Rattle' + name] + '/tests'

function applicationClaims() {
    return Object.fromEntries(Object.entries(scopes).map(([name, scope]) => {
        const roots = Object.fromEntries(statements(scope).map((suffix, index) => [
            'Application.' + suffix, digest(`${name}:${index}`)
        ]))
        return [name, { modules: 228, roots, sources: digest(name + ':sources'), closure: digest(name + ':closure') }]
    }))
}

function projectFixture() {
    const root = mkdtempSync(join(tmpdir(), 'rattle-generated-'))
    const prefix = join(root, 'release')
    const review = join(root, 'review')
    const sourceDir = join(review, 'src')
    mkdirSync(sourceDir, { recursive: true })
    const { receipt } = buildFixture().certificate
    const files = {
        'Kit.antt': 'produced : Build\nproduced = ' + buildTerm(receipt) + '\n',
        'Proof.antt': 'pub answer : ℕ\nanswer = 42\n',
        'Lib.antt': 'expected : Build\nexpected = ' + buildTerm(receipt) + '\n'
    }
    for (const [name, text] of Object.entries(files)) writeFileSync(join(sourceDir, name), text)
    const mounts = Object.fromEntries(Object.entries(mountPaths).map(([name, path]) => [
        name, join(prefix, 'support', path)
    ]))
    writeFileSync(join(review, 'antt-project.json'), JSON.stringify({
        name: 'Application', mounts, 'native-extensions': ['nat', 'char', 'string']
    }) + '\n')
    const certificate = { receipt, modules: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, digest(text)])) }
    const snapshot = inventory(sourceDir)
    return {
        root, prefix, review, sourceDir, files, mounts, certificate,
        claim: { modules: snapshot.count, sources: applicationHash(sourceDir, snapshot.rows, receipt), roots: {
            'Application.receipt': digest('receipt'), 'Application.source': digest('source'),
            'Application.target': digest('target')
        } }
    }
}

function buildFixture() {
    const output = examples.tickets.output
    const hashes = {
        stage: digest('stage'), report: digest('build'), driver: digest('driver'), inspector: digest('inspect'),
        revision: '1'.repeat(40), checker: digest('checker'), compiler: digest('compiler'),
        generator: digest('generator'), source: digest('main source'), mir: digest('MIR'), module: digest('WASM')
    }
    const build = {
        flags: ['--wasm'], commands: { compiler: ['compiler'], generator: ['generator'] },
        stage: hashes.stage, driver: hashes.driver, inspector: hashes.inspector,
        proof: 'unchecked', revision: hashes.revision, profile: 'node', node: process.version,
        compiler: hashes.compiler, generatorBinary: hashes.generator,
        source: hashes.source, mir: hashes.mir, module: hashes.module
    }
    const result = {
        proof: 'unchecked', scope: 'finite-mir', module: hashes.module, code: 0, reason: 'return',
        stdout: digest(output), outputBytes: Buffer.byteLength(output)
    }
    const certificate = {
        build, checker: hashes.checker, scope: 'finite-mir',
        receipt: { scope: result.scope, profile: build.profile, flags: build.flags, commands: build.commands, files: {
            compiler: hashes.compiler, generator: hashes.generator, stage: hashes.stage, 'build.json': hashes.report,
            driver: hashes.driver, inspector: hashes.inspector, proofs: digest('proofs'),
            'main.rt': hashes.source, 'program.rtm': hashes.mir, 'program.wasm': hashes.module, 'checker': hashes.checker
        } },
        code: 0, reason: 'return', stdout: digest(output), outputBytes: Buffer.byteLength(output)
    }
    return { build, result, certificate, hashes }
}

test('applications accepts the complete exact root set for every installed example', () => {
    const claims = applicationClaims()
    const parsed = applications(JSON.stringify(claims))
    assert.deepEqual(Object.keys(parsed).sort(), Object.keys(examples).sort())
    for (const [name, claim] of Object.entries(parsed)) {
        assert.deepEqual(Object.keys(claim.roots), statements(examples[name].scope).map(root => 'Application.' + root))
    }
})

test('applications rejects missing, extra, malformed and duplicate scope roots', () => {
    const missing = applicationClaims()
    delete missing.tickets.roots['Application.target']
    assert.throws(() => applications(JSON.stringify(missing)), /Different roots for tickets/)

    const extra = applicationClaims()
    extra.counter.roots['Application.not-in-scope'] = digest('extra')
    assert.throws(() => applications(JSON.stringify(extra)), /Different roots for counter/)

    const incomplete = applicationClaims()
    delete incomplete.credit.closure
    assert.throws(() => applications(JSON.stringify(incomplete)))
    incomplete.credit.closure = 'bad'
    assert.throws(() => applications(JSON.stringify(incomplete)), /Invalid hash for credit/)
    const malformed = applicationClaims()
    malformed.order.roots['Application.source'] = 'bad-hash'
    assert.throws(() => applications(JSON.stringify(malformed)), /Invalid hash for order/)

    const duplicate = JSON.stringify(applicationClaims()).replace('"modules":228', '"modules":228,"modules":229')
    assert.throws(() => applications(duplicate), /modules/)
})

test('checkProject accepts exact mounts and certificate-bound source files', () => {
    const f = projectFixture()
    try {
        const checked = checkProject(f.review, f.prefix, f.certificate, f.claim)
        assert.equal(checked.count, 3)
        assert.equal(checked.hash, inventory(f.sourceDir).hash)
        assert.notEqual(checked.hash, f.claim.sources)
    } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('Independent workers compare every byte except the validated installation path', () => {
    const a = projectFixture(), b = projectFixture()
    const signature = (f, snapshot = inventory(f.root)) => generatedProjectHash(snapshot, f.review, f.prefix)
    try {
        assert.notEqual(inventory(a.root).hash, inventory(b.root).hash)
        assert.equal(signature(a), signature(b))
        const before = inventory(b.root)
        const manifest = join(b.review, 'antt-project.json')
        const text = readFileSync(manifest, 'utf8')
        writeFileSync(manifest, text + '\n')
        assert.throws(() => signature(b, before), /Changed proof manifest/)
        assert.notEqual(signature(a), signature(b))
        writeFileSync(manifest, text.replace(b.mounts.std, join(b.prefix, 'outside')))
        assert.throws(() => signature(b), /Different proof inputs/)
        writeFileSync(manifest, text)
        writeFileSync(join(b.sourceDir, 'Proof.antt'), 'pub answer : ℕ\nanswer = 43\n')
        assert.notEqual(signature(a), signature(b))
        assert.throws(() => signature(b, { rows: [] }), /Expected one proof manifest/)
    } finally {
        rmSync(a.root, { recursive: true, force: true })
        rmSync(b.root, { recursive: true, force: true })
    }
})

test('checkProject rejects a changed mount map', () => {
    const f = projectFixture()
    try {
        const projectPath = join(f.review, 'antt-project.json')
        const changed = JSON.parse(readFileSync(projectPath, 'utf8'))
        changed.mounts.native = join(f.prefix, 'elsewhere/native')
        writeFileSync(projectPath, JSON.stringify(changed) + '\n')
        assert.throws(() => checkProject(f.review, f.prefix, f.certificate, f.claim), /Different proof inputs/)
    } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('checkProject rejects an edited source even if its certificate module hash is refreshed', () => {
    const f = projectFixture()
    try {
        const changed = f.files['Lib.antt'] + '\n-- edit\n'
        writeFileSync(join(f.sourceDir, 'Lib.antt'), changed)
        f.certificate.modules['Lib.antt'] = digest(changed)
        assert.throws(() => checkProject(f.review, f.prefix, f.certificate, f.claim), /Application sources changed/)
    } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('checkProject rejects source edits and unlisted files', () => {
    const f = projectFixture()
    try {
        writeFileSync(join(f.sourceDir, 'Lib.antt'), f.files['Lib.antt'] + '\n-- edit\n')
        assert.throws(() => checkProject(f.review, f.prefix, f.certificate, f.claim), /Different certificate modules/)
        writeFileSync(join(f.sourceDir, 'Lib.antt'), f.files['Lib.antt'])
        writeFileSync(join(f.sourceDir, 'Extra.antt'), 'extra module\n')
        assert.throws(() => checkProject(f.review, f.prefix, f.certificate, f.claim), /Different certificate modules/)
        f.certificate.modules['Extra.antt'] = digest('extra module\n')
        assert.throws(() => checkProject(f.review, f.prefix, f.certificate, f.claim), /Application sources changed/)
    } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('checkBuild accepts a matching installed receipt and finite-MIR result', () => {
    const f = buildFixture()
    assert.doesNotThrow(() => checkBuild('tickets', f.build, f.result, f.certificate, f.hashes))
})

test('checkBuild rejects artifact, tool, profile and output mismatches', () => {
    const f = buildFixture()
    const badArtifact = structuredClone(f.certificate)
    badArtifact.receipt.files['program.wasm'] = digest('different wasm')
    assert.throws(() => checkBuild('tickets', f.build, f.result, badArtifact, f.hashes), /Different receipt for program.wasm/)

    const badTool = structuredClone(f.hashes)
    badTool.checker = digest('other checker')
    assert.throws(() => checkBuild('tickets', f.build, f.result, f.certificate, badTool), /Different proof tools/)

    const badResult = { ...f.result, stdout: digest('different output') }
    assert.throws(() => checkBuild('tickets', f.build, badResult, f.certificate, f.hashes), /Different output/)

    const badScope = { ...f.result, scope: 'counter' }
    assert.throws(() => checkBuild('tickets', f.build, badScope, f.certificate, f.hashes), /Unexpected proof scope/)
})

test('The release binds its own tools and keeps the approved example', () => {
    const f = projectFixture()
    try {
        const { receipt, modules } = f.certificate
        const update = (key, text) => {
            const before = buildTerm(receipt)
            receipt.files[key] = digest(text)
            for (const file of ['Kit.antt', 'Lib.antt']) {
                const path = join(f.sourceDir, file)
                const next = readFileSync(path, 'utf8').replace(before, buildTerm(receipt))
                writeFileSync(path, next)
                modules[file] = digest(next)
            }
        }
        for (const key of ['stage', 'compiler', 'generator', 'checker', 'build.json']) {
            const before = inventory(f.sourceDir).hash
            update(key, 'next ' + key)
            const after = checkProject(f.review, f.prefix, f.certificate, f.claim)
            assert.notEqual(after.hash, before)
            const candidate = buildFixture()
            candidate.certificate.receipt.files[key] = receipt.files[key]
            assert.throws(() => checkBuild('tickets', candidate.build, candidate.result,
                candidate.certificate, candidate.hashes), /Different receipt/)
        }
        update('proofs', 'unreviewed model')
        assert.throws(() => checkProject(f.review, f.prefix, f.certificate, f.claim), /Application sources changed/)
    } finally { rmSync(f.root, { recursive: true, force: true }) }
})

test('Each generated receipt must occur exactly once in its own file', () => {
    const f = projectFixture()
    try {
        for (const text of ['', f.files['Lib.antt'].repeat(2)]) {
            writeFileSync(join(f.sourceDir, 'Lib.antt'), text)
            f.certificate.modules['Lib.antt'] = digest(text)
            assert.throws(() => checkProject(f.review, f.prefix, f.certificate, f.claim), /Different build term/)
        }
    } finally { rmSync(f.root, { recursive: true, force: true }) }
})

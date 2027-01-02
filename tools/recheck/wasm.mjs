import { deepStrictEqual } from 'node:assert'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { buildTerm } from '../wasm/proofs/artifact.mjs'
import { parseUnique } from '../tolk/src/json.ts'
import { Evidence, inventory, unchanged } from './evidence.mjs'
import { digest, elaboration, requireCheck, sha256 } from './read.mjs'

const read = file => readFileSync(file, 'utf8')
const native = ['nat', 'char', 'string']
const limits = ['--step-limit', '1200000000']

// Leave time for the worker to record a timeout before the Actions step ends.
export const commandTimeoutMinutes = 315
const mounts = {
    RattleWasmOutput: 'tools/wasm/proofs/output', wasm: 'tools/wasm/proofs',
    RattleWasm: 'tools/wasm/proofs/core', native: 'antt/lib/native', std: 'antt/lib'
}
for (const name of ['Denotation', 'Ieee', 'Integers', 'Language', 'Machine', 'Memory', 'Trees']) {
    mounts['Rattle' + name] = 'rattle/logic/semantics/' + name.toLowerCase()
}
for (const name of ['Language', 'Machine']) mounts['Rattle' + name + 'Tests'] = mounts['Rattle' + name] + '/tests'

const counter = 'request=1 accepted=true last=1 count=7\nrequest=1 accepted=false last=1 count=7\nrequest=2 accepted=true last=2 count=8\n'
export const examples = {
    entry: { scope: 'u8-entry', output: '', exit: 42 },
    tickets: { scope: 'finite-mir', output: 'Fare 42\n' },
    tickets35: { scope: 'finite-mir', output: 'Fare 35\n', from: 'tickets', change: ['Poll::Ready(1.5)', 'Poll::Ready(1.25)'] },
    order: { scope: 'finite-mir', output: 'Order 17\nTotal 42\n', heap: true },
    declined: { scope: 'finite-mir', output: 'Order 17\nShort 7\n', from: 'order',
        change: ['let balance = 50u32;', 'let balance = 35u32;'], exit: 1, heap: true },
    counter: { scope: 'counter', output: counter, heap: true },
    credit: { scope: 'credit', profile: 'library', output: '60\n60\n100\n0\n' },
    seconds: { scope: 'pure-u32', profile: 'library', output: '125s = 2m 5s\n' },
    sequence: { scope: 'word-u32', profile: 'library', output: '4294967294 to 4, 6 packets\n' },
    echo: { scope: 'echo', profile: 'ffi', output: '' }
}

export function statements(scope) {
    if (scope === 'u8-entry') return ['receipt', 'checked', 'linked', 'Proof.translation']
    if (scope === 'finite-mir') return ['receipt', 'source', 'target']
    if (scope === 'counter') return ['receipt', 'checked-run', 'checked-steps']
    return ['receipt', 'checked', 'linked']
}

export function applications(text) {
    const list = parseUnique(text)
    deepStrictEqual(Object.keys(list).sort(), Object.keys(examples).sort(), 'Missing application')
    for (const [name, claim] of Object.entries(list)) {
        const { roots, modules, sources, closure } = claim
        deepStrictEqual(Object.keys(claim).sort(), ['closure', 'modules', 'roots', 'sources'])
        const names = statements(examples[name].scope).map(key => 'Application.' + key)
        deepStrictEqual(Object.keys(roots), names, 'Different roots for ' + name)
        for (const hash of [closure, sources, ...Object.values(roots)])
            requireCheck(typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash), 'Invalid hash for ' + name)
        requireCheck(Number.isSafeInteger(modules) && modules > 0, 'Invalid module count for ' + name)
    }
    return list
}

// The release revision is part of build.json and the stage inventory.
// Compare the whole generated program across releases, binding these five
// entries to the installed tools and the actual report in checkBuild.
// Both kernels always read the original files, including both receipts.
export function applicationHash(src, rows, receipt) {
    const files = { ...receipt.files }
    for (const name of ['stage', 'compiler', 'generator', 'checker', 'build.json']) {
        requireCheck(Object.hasOwn(files, name), 'Missing receipt entry ' + name)
        files[name] = '0'.repeat(64)
    }
    const original = buildTerm(receipt)
    const pinned = buildTerm({ ...receipt, files })
    const replace = new Map([['Kit.antt', 'produced'], ['Lib.antt', 'expected']])
    const selected = rows.map(([file, hash]) => {
        if (!replace.has(file)) return [file, hash]
        const label = '\n' + replace.get(file) + ' = '
        const source = read(join(src, file))
        const pieces = source.split(label + original + '\n')
        requireCheck(sha256(source) === hash && pieces.length === 2, 'Different build term in ' + file)
        replace.delete(file)
        return [file, sha256(pieces.join(label + pinned + '\n'))]
    })
    requireCheck(!replace.size, 'Missing generated receipt')
    return sha256(JSON.stringify(selected))
}

function proofManifest(review, prefix) {
    const source = read(join(review, 'antt-project.json'))
    const expected = Object.fromEntries(Object.entries(mounts).map(([id, path]) => [id, join(prefix, 'support', path)]))
    const project = parseUnique(source)
    deepStrictEqual(project, { name: 'Application', mounts: expected, 'native-extensions': native }, 'Different proof inputs')
    return { source, expected }
}

// Each worker installs the same archive under its own temporary directory.
// Replace only the checked mount values. Keep every other byte in the comparison.
export function generatedProjectHash(snapshot, review, prefix) {
    const { source, expected } = proofManifest(review, prefix)
    let portable = source
    for (const [id, path] of Object.entries(expected)) {
        const parts = portable.split(JSON.stringify(path))
        requireCheck(parts.length === 2, 'Missing or repeated proof mount ' + id)
        portable = parts.join(JSON.stringify(join('support', mounts[id])))
    }
    let manifests = 0
    const rows = snapshot.rows.map(([file, hash]) => {
        if (file !== 'review/antt-project.json') return [file, hash]
        manifests++
        requireCheck(hash === sha256(source), 'Changed proof manifest')
        return [file, sha256(portable)]
    })
    requireCheck(manifests === 1, 'Expected one proof manifest')
    return sha256(JSON.stringify(rows))
}

// Bind the exact files the release checker read to the approved application.
export function checkProject(review, prefix, certificate, claim) {
    proofManifest(review, prefix)
    const sources = inventory(join(review, 'src'))
    requireCheck(sources.rows.every(([file, hash]) => file.endsWith('.antt') && typeof hash === 'string'), 'Unexpected application file')
    deepStrictEqual(Object.fromEntries(sources.rows), certificate.modules, 'Different certificate modules')
    const pinned = applicationHash(join(review, 'src'), sources.rows, certificate.receipt)
    requireCheck(pinned === claim.sources, 'Application sources changed')
    return sources
}

function prepareExample(name, cwd, prefix) {
    const { change, from = name } = examples[name]
    if (name === 'entry') {
        mkdirSync(cwd)
        writeFileSync(join(cwd, 'main.rt'), 'fn main() -> u8 { 20 + 22 }\n')
    } else {
        cpSync(join(prefix, 'examples', from), cwd, { recursive: true, force: false, errorOnExist: true })
    }
    if (change) {
        const path = join(cwd, 'main.rt')
        const source = read(path)
        requireCheck(source.split(change[0]).length === 2, 'Expected one source change for ' + name)
        writeFileSync(path, source.replace(...change))
    }
}

export function checkBuild(name, build, result, certificate, hashes) {
    const { scope, profile = 'node', output, exit = 0, heap } = examples[name]
    const { revision, checker, compiler, generator, source, mir, module, stage, report, driver, inspector } = hashes
    deepStrictEqual(certificate.build, build, 'Different build in the certificate')
    requireCheck(build.proof === 'unchecked' && result.proof === 'unchecked', 'Unexpected general proof claim')
    requireCheck(build.revision === revision && build.profile === profile && build.node === process.version,
        'Unexpected build for ' + name)
    requireCheck(build.compiler === compiler && build.generatorBinary === generator && certificate.checker === checker,
        'Different proof tools')
    requireCheck(build.source === source && build.mir === mir && build.module === module && result.module === module,
        'Different program in the proof')
    requireCheck(build.stage === stage && build.driver === driver && build.inspector === inspector, 'Different driver or stage')
    const { files, ...details } = certificate.receipt
    deepStrictEqual(details, { scope, profile, flags: build.flags, commands: build.commands }, 'Different build request')
    const inputs = {
        checker, compiler, generator, stage, driver, inspector,
        'build.json': report, 'main.rt': source, 'program.rtm': mir, 'program.wasm': module
    }
    for (const [file, hash] of Object.entries(inputs))
        requireCheck(typeof hash === 'string' && files[file] === hash, 'Different receipt for ' + file)
    requireCheck(result.scope === scope && certificate.scope === scope, 'Unexpected proof scope')
    for (const claim of [result, certificate]) {
        if (heap) requireCheck(claim.paths === 77 && claim.traces === 69, 'Missing allocator paths')
        if (scope !== 'finite-mir') continue
        requireCheck(claim.code === exit && claim.reason === (exit ? 'user-abort' : 'return'), 'Unexpected stop')
        requireCheck(claim.stdout === sha256(output) && claim.outputBytes === Buffer.byteLength(output), 'Different output')
    }
}

function runExample(evidence, prefix, name, claim, split = undefined) {
    const { scope, profile = 'node', output, exit = 0 } = examples[name]
    const cwd = join(evidence.out, name)
    const cli = join(prefix, 'bin/rattle-wasm')
    const bundle = join(cwd, '.rattle-wasm')
    const file = join(bundle, 'certificate.json')
    const review = join(cwd, 'review')
    const run = (step, command, args, expected = 0) => {
        const id = name + '-' + step
        const cache = join(evidence.out, id + '-cache')
        mkdirSync(cache)
        return evidence.run(id, command, args, { cwd, expected, cache })
    }
    const reject = (step, reason) => {
        const log = run(step, cli, ['verify', '--from-mir', '--emit-antt', 'rejected'], 2)
        requireCheck(log.stderr.includes(reason) && !existsSync(join(cwd, 'rejected')), 'Unexpected refusal for ' + step)
    }
    evidence.stage(name + ' sources')
    prepareExample(name, cwd, prefix)
    if (name === 'tickets35') {
        cpSync(join(evidence.out, 'tickets/.rattle-wasm'), bundle, { recursive: true })
        reject('stale-source', 'Changed program.rtm')
    }
    const flags = profile === 'node' ? [] : ['--' + profile]
    const build = parseUnique(run('build', cli, ['build', ...flags]).stdout)
    requireCheck(!existsSync(file), 'Build kept an old certificate')
    const executable = join(bundle, 'program.wasm')
    const actual = profile === 'library'
        ? run('run', process.execPath, name === 'credit' ? ['main.mjs', executable] : ['main.mjs'])
        : run('run', cli, ['run', ...flags], exit)
    requireCheck(actual.stdout === output, 'Unexpected output for ' + name)
    if (profile !== 'library')
        requireCheck(actual.stderr.trim() === (name === 'declined' ? 'user-abort' : 'return'), 'Unexpected stop for ' + name)
    if (name === 'tickets35') {
        cpSync(join(evidence.out, 'tickets/.rattle-wasm/certificate.json'), file)
        reject('stale-certificate', 'Certificate differs')
        renameSync(file, join(cwd, 'stale.json'))
    }
    const extra = scope === 'finite-mir' ? ['--from-mir'] : []
    const proof = run('prove', cli, ['prove', ...extra])
    const original = read(file)
    const certificate = parseUnique(original)
    const result = run('verify', cli, ['verify', ...extra, '--emit-antt', 'review'])
    requireCheck(result.stdout === proof.stdout && read(file) === original, 'Verification changed the result')
    if (name === 'tickets') {
        writeFileSync(file, JSON.stringify({ ...certificate, stdout: sha256(examples.tickets35.output) }))
        reject('changed-output', 'Certificate differs')
        writeFileSync(file, original)
    }
    evidence.stage(name + ' evidence')
    const report = read(join(bundle, 'build.json'))
    deepStrictEqual(parseUnique(report), build, 'Different saved build')
    const hashes = {
        report: sha256(report), stage: digest(join(prefix, 'stage/SHA256SUMS')),
        driver: digest(join(prefix, 'driver.mjs')), inspector: digest(join(prefix, 'inspect.mjs')),
        revision: evidence.data.revision, checker: evidence.data.tools.antt.sha256,
        compiler: digest(join(prefix, 'stage/compiler')), generator: digest(join(prefix, 'stage/generator')),
        source: digest(join(cwd, 'main.rt')), mir: digest(join(bundle, 'program.rtm')), module: digest(executable)
    }
    checkBuild(name, build, parseUnique(result.stdout), certificate, hashes)
    evidence.record(name + '-certificate', certificate)
    const sources = checkProject(review, prefix, certificate, claim)
    const snapshot = inventory(cwd)
    evidence.record(name + '-files', snapshot)
    recheck(evidence, name, review, claim, sources.count, split)
    unchanged(snapshot, inventory(cwd), name)
    evidence.data.applications ??= {}
    evidence.data.applications[name] = {
        claim,
        sourceInventory: sources.hash,
        sourceCount: sources.count,
        generatedProject: generatedProjectHash(snapshot, review, prefix),
        certificate: digest(file),
        build: sha256(report)
    }
}

// Verification has just checked the emitted files without a cache. Run the
// checker separately so the evidence includes its own log and declaration count.
export function exportFiles(cache) {
    // The kernels open the modules in the cache root and long/. Compare the
    // declaration records too, without counting them as kernel inputs.
    const rows = inventory(cache).rows.filter(([name, hash]) => {
        requireCheck(typeof hash === 'string', 'Link in export cache ' + name)
        return name.endsWith('.oantt')
    })
    return { count: rows.length, hash: sha256(JSON.stringify(rows)), rows }
}

export function recheck(evidence, name, cwd, claim, modules, split = undefined) {
    const antt = evidence.data.tools.antt.path
    const args = ['-j', '1', ...limits, '--process-memory', '10GiB', 'src']
    const check = (id, cache) => {
        const log = evidence.run(id, antt, ['check', ...(cache ? [] : ['--no-cache']), ...args], { cwd, cache })
        const result = elaboration(log.stdout + log.stderr)
        requireCheck(result.modules === modules, 'Missing generated module for ' + name)
        return result
    }
    const expected = check(name + '-fresh')
    const reports = []
    const passes = split ? [split.pass] : [1, 2]
    for (const n of passes) {
        const id = name + '-' + n
        evidence.stage(id + ' empty cache')
        const cache = join(evidence.out, id + '-cache')
        mkdirSync(cache)
        requireCheck(!readdirSync(cache).length, 'Nonempty export cache')
        deepStrictEqual(check(id + '-export', cache), expected, 'Changed declaration count for ' + name)
        const states = exportFiles(cache)
        evidence.record(id + '-files', states)
        const moduleCount = inventory(cache, true).count
        requireCheck(moduleCount === claim.modules, 'Different dependency count for ' + name)
        const proof = evidence.check(id, {
            roots: claim.roots, native, closure: claim.closure, application: true
        }, [cache], cwd, [...limits, '--process-memory', '12GiB'])
        unchanged(states, exportFiles(cache), id)
        reports.push({ ...proof, modules: states.hash, moduleCount })
    }
    if (split) {
        requireCheck(reports.length === 1, 'Split pass did not produce exactly one export')
        evidence.data.checks[name] = { ...reports[0], source: expected }
    } else {
        evidence.accept(name, ...reports)
        evidence.data.checks[name].source = expected
    }
}

export function installed(evidence, dir, revision, group, split = undefined) {
    evidence.stage('release archive')
    const prefix = resolve(dir)
    requireCheck(!process.env.RATTLE_WASM_STAGE, 'Remove the stage override')
    requireCheck(/^[0-9a-f]{40}$/.test(revision) && read(join(prefix, 'REVISION')) === revision + '\n',
        'Unexpected release revision')
    requireCheck(read(join(prefix, 'NODE_VERSION')).trim() === process.version, 'Wrong Node version for this archive')
    evidence.data.revision = revision
    evidence.data.harness = Object.fromEntries(['evidence.mjs', 'read.mjs', 'wasm.mjs', 'split.mjs'].map(file =>
        [file, digest(join(import.meta.dirname, file))]))
    if (split) {
        requireCheck(['order', 'counter', 'declined'].includes(group), 'Split mode is limited to large examples')
        requireCheck([1, 2].includes(split.pass), 'Invalid split pass')
        requireCheck(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(split.worker), 'Invalid split worker id')
        requireCheck(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(split.attempt), 'Invalid split attempt id')
        requireCheck(/^[0-9a-f]{40}$/.test(split.harnessRevision), 'Invalid harness revision')
        requireCheck(/^[a-f0-9]{64}$/.test(split.archiveSha256), 'Invalid archive SHA-256')
        const archiveStat = lstatSync(split.archive)
        requireCheck(archiveStat.isFile() && !archiveStat.isSymbolicLink(), 'Release archive must be a regular file')
        requireCheck(digest(split.archive) === split.archiveSha256, 'Release archive SHA-256 differs')
        evidence.data.archiveSha256 = split.archiveSha256
        evidence.data.split = { protocol: 'application-proof-split-v1', group, pass: split.pass,
            worker: split.worker, attempt: split.attempt,
            harnessRevision: split.harnessRevision, archiveSha256: split.archiveSha256 }
    }
    evidence.data.cache = split
        ? 'One check without a cache and one independent export of the emitted project'
        : 'One check without a cache and two independent exports of the emitted project'
    const snapshot = inventory(prefix)
    evidence.data.archiveInputs = snapshot.hash
    evidence.record('installed', snapshot)
    evidence.tool('antt', join(prefix, 'support/antt/target/debug/antt'))
    evidence.tool('antt-core')
    const manifest = join(import.meta.dirname, 'applications.json')
    evidence.stage('application list')
    const text = read(manifest)
    const claims = applications(text)
    evidence.data.claims = sha256(text)
    const selected = group === 'fare' ? ['tickets', 'tickets35'] : [group]
    requireCheck(selected.every(key => Object.hasOwn(examples, key)) &&
        (group === 'fare' || !group.startsWith('tickets')), 'Unexpected example group')
    for (const name of selected) {
        // Keep each worker's output report limited to one independent cache export.
        runExample(evidence, prefix, name, claims[name], split)
    }
    evidence.stage('input comparison')
    unchanged(snapshot, inventory(prefix), 'installed archive')
    requireCheck(read(manifest) === text, 'Changed application list')
    evidence.finish(selected, split ? 'pass-complete' : 'passed')
}

if (import.meta.main) {
    const keys = ['dir', 'revision', 'bin', 'out', 'group', 'pass', 'worker', 'attempt',
        'harness-revision', 'archive', 'archive-sha256']
    const { values } = parseArgs({ options: Object.fromEntries(keys.map(key => [key, { type: 'string' }])) })
    requireCheck(['dir', 'revision', 'bin', 'out', 'group'].every(key => values[key]),
        'Use --dir WASM --revision SHA --bin DIR --out NEW_DIR --group NAME')
    const evidence = new Evidence(values.out, values.bin, 1, commandTimeoutMinutes * 60 * 1000)
    try {
        const split = values.pass ? {
            pass: Number(values.pass), worker: values.worker, attempt: values.attempt,
            harnessRevision: values['harness-revision'], archive: values.archive,
            archiveSha256: values['archive-sha256']
        } : undefined
        requireCheck(!values.pass || (values.worker && values.attempt && values['harness-revision'] &&
            values.archive && values['archive-sha256']), 'Split mode requires worker, attempt, harness revision, and archive digest')
        requireCheck(values.pass || (!values.worker && !values.attempt && !values['harness-revision'] &&
            !values.archive && !values['archive-sha256']), 'Split-only options require --pass')
        installed(evidence, values.dir, values.revision, values.group, split)
    } catch (error) {
        evidence.fail(error)
    }
}

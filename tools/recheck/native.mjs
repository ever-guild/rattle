import { deepStrictEqual } from 'node:assert'
import {
    chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
    renameSync, rmSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { ruleTarget } from '../tolk/src/rule-target.ts'
import { Evidence, inventory, unchanged } from './evidence.mjs'
import { digest, requireCheck } from './read.mjs'
import { proofList } from './profiles.mjs'

const root = resolve(import.meta.dirname, '../..')
const model = 'tools/contracts/model'
const rule = 'tools/tolk/tests/fixtures/rule'
const inputs = [model, rule, 'tools/tolk/fixtures/MODULE.bazel', 'tools/tolk/src/rule-target.ts']
const read = file => readFileSync(file, 'utf8')
const library = name => 'external/rattle+/library/' + name + '/' + name + '.contracts.cache'
const common = ['external/rattle+/bazel/checked_logic', library('core')]

// Bazel writes each theorem after its dependencies. The checker needs the same order.
export const exportsByTarget = {
    program: [...common, ...['global', 'alloc', 'os', 'access', 'heap', 'std'].map(library), 'program.theorem.cache'],
    rule: [...common, 'rule/rule.contracts.cache', 'rule/rule.theorem.cache']
}

function materialize(src, project) {
    mkdirSync(project)
    for (const name of ['BUILD.bazel', 'MODULE.bazel', 'MODULE.bazel.lock',
        'src/main.rt', 'specs/Lib.antt', 'proofs/Lib.antt']) {
        const [dir] = name.split('/')
        if (dir !== name) mkdirSync(join(project, dir))
        copyFileSync(join(src, model, name), join(project, name))
    }
    requireCheck(digest(join(src, 'tools/tolk/fixtures/MODULE.bazel')) === digest(join(project, 'MODULE.bazel')),
        'The rule and the client use different Rattle dependencies')
    const pkg = join(project, 'rule')
    mkdirSync(pkg)
    writeFileSync(join(pkg, 'BUILD.bazel'), ruleTarget)
    for (const [file, folder] of [['lib.rt', 'src'], ['Spec.antt', 'specs'], ['Proof.antt', 'proofs']]) {
        mkdirSync(join(pkg, folder))
        copyFileSync(join(src, rule, file), join(pkg, folder, folder === 'src' ? file : 'Lib.antt'))
    }
}

// Bazel marks its output directories read only. Leave installed tools and repository caches alone.
function removeScratch(dir) {
    function writable(path) {
        const stat = lstatSync(path)
        if (!stat.isDirectory()) return
        if (!(stat.mode & 0o200)) chmodSync(path, stat.mode | 0o700)
        for (const entry of readdirSync(path, { withFileTypes: true }))
            if (entry.isDirectory()) writable(join(path, entry.name))
    }
    writable(dir)
    rmSync(dir, { recursive: true })
}

function products(bin) {
    const outputs = ['program', 'program.theorem', 'program.verdict',
        'rule/rule.contracts', 'rule/rule.typing', 'rule/rule.theorem']
    const hashes = {}
    for (const name of outputs) {
        const path = join(bin, name)
        requireCheck(lstatSync(path).isFile() && lstatSync(path).size > 0, 'Missing output ' + name)
        hashes[name] = digest(path)
    }
    requireCheck(hashes.program === hashes['program.verdict'], 'Unverified program')
    return hashes
}

function buildAndCheck(evidence, pass, claims, src, toolchain, offline) {
    const id = 'build-' + pass
    evidence.stage(id + ' inputs')
    const dir = mkdtempSync(join(tmpdir(), 'rattle-proof-'))
    const cwd = join(dir, 'project')
    const installed = join(cwd, '.rattle')
    let mounted = false
    try {
        const cache = join(dir, 'cache')
        mkdirSync(cache)
        materialize(src, cwd)
        const prepared = inventory(cwd)
        evidence.record(id + '-sources', prepared)
        // Keep the installed sources inside this workspace even when Bazel isolates /tmp.
        renameSync(toolchain, installed)
        mounted = true
        const args = ['--batch', '--output_base=' + join(dir, 'output'), '--ignore_all_rc_files',
            'build', '--define=checked=off', '--jobs=' + evidence.jobs, '--local_resources=memory=8192',
            '--lockfile_mode=error', '--noshow_progress', ...(offline ? ['--repository_disable_download'] : []),
            '//:program', '//rule:rule']
        evidence.run(id, evidence.data.tools.bazel.path, args, { cwd, cache, timeout: 5400000 })
        evidence.stage(id + ' outputs')
        for (const [name, hash] of prepared.rows)
            requireCheck(digest(join(cwd, name)) === hash, 'Build changed ' + name)
        const bin = join(cwd, 'bazel-bin')
        const compiler = join(bin, 'external/rattle+/rattle')
        const hashes = { ...products(bin), compiler: digest(compiler) }
        requireCheck(hashes.compiler === evidence.data.tools.rattle.sha256, 'Bazel used a different release compiler')
        evidence.record(id + '-outputs', hashes)
        const reports = {}
        for (const [name, dirs] of Object.entries(exportsByTarget))
            reports[name] = evidence.check(name + '-' + pass, claims[name], dirs, bin)
        deepStrictEqual(hashes, { ...products(bin), compiler: digest(compiler) }, 'Artifacts changed during recheck')
        return { reports, hashes, inputs: prepared.hash }
    } finally {
        if (mounted) renameSync(installed, toolchain)
        removeScratch(dir)
    }
}

export function native(evidence, { build, bazel, offline, pinned }) {
    const git = (id, ...args) => evidence.run(id, 'git', args, { cwd: root }).stdout.trim()
    const revision = git('revision', 'rev-parse', '--verify', 'HEAD')
    evidence.data.revision = revision
    evidence.data.scope = pinned ? 'installed release' : 'release candidate'
    evidence.data.cache = 'Two empty output bases with checked=off and separate empty AnTT caches'
    const claims = proofList(evidence)
    evidence.tool('antt-core')
    const bazelPath = resolve(bazel)
    evidence.stage('Bazel identity')
    const sha256 = digest(bazelPath)
    requireCheck(sha256 === '7f775b54bbec487efaf0f49ccda1d2ed02cd34f582edfdd6aeeec76e39ef585c', 'Unexpected Bazel executable')
    const version = evidence.run('bazel-version', bazelPath, ['--version']).stdout.trim()
    requireCheck(version === 'bazel 9.3.1', 'Unexpected Bazel version')
    evidence.data.tools.bazel = { path: bazelPath, sha256, version }
    git('inputs', 'diff', '--exit-code', revision, '--', ...inputs)
    const release = read(join(root, model, '.rattle-version')).trim()
    const expected = pinned ? git('release', 'rev-parse', '--verify', release + '^{commit}') : revision
    evidence.stage('compiler revision')
    const path = resolve(build, 'rattle')
    const marker = resolve(build, 'REVISION')
    requireCheck(read(marker) === expected + '\n', 'Compiler and source revision differ')
    evidence.data.tools.rattle = { path, sha256: digest(path), version: expected }
    const scratch = mkdtempSync(join(tmpdir(), 'rattle-inputs-'))
    try {
        function snapshot(name, sha, paths) {
            const archive = join(scratch, name + '.tar')
            git(name + '-archive', 'archive', '--output', archive, sha, '--', ...paths)
            const dest = join(scratch, name)
            mkdirSync(dest)
            evidence.run(name + '-extract', 'tar', ['-xf', archive], { cwd: dest })
            return dest
        }
        const src = snapshot('fixtures', revision, inputs)
        const toolchain = snapshot('compiler', expected, ['rattle', 'antt', 'x86-model'])
        mkdirSync(join(toolchain, 'rattle/build'), { recursive: true })
        copyFileSync(path, join(toolchain, 'rattle/build/rattle'))
        copyFileSync(marker, join(toolchain, 'rattle/build/REVISION'))
        const sources = inventory(scratch)
        evidence.record('sources', sources)
        evidence.data.prepared = sources.hash
        const builds = [1, 2].map(pass => {
            const built = buildAndCheck(evidence, pass, claims, src, toolchain, offline)
            evidence.stage('build-' + pass + ' input comparison')
            unchanged(sources, inventory(scratch), 'compiler and fixtures')
            evidence.verifyTools()
            return built
        })
        evidence.stage('build comparison')
        requireCheck(read(marker) === expected + '\n', 'Compiler revision changed')
        requireCheck(builds[0].inputs === builds[1].inputs, 'Different build inputs')
        deepStrictEqual(builds[0].hashes, builds[1].hashes, 'Different program or proof artifacts')
        evidence.data.buildInputs = builds[0].inputs
        evidence.data.products = builds[0].hashes
        for (const name of Object.keys(exportsByTarget))
            evidence.accept(name, builds[0].reports[name], builds[1].reports[name])
        git('unchanged', 'diff', '--exit-code', revision, '--', ...inputs)
        proofList(evidence)
    } finally {
        removeScratch(scratch)
    }
    evidence.finish(Object.keys(exportsByTarget))
}

if (import.meta.main) {
    const { values } = parseArgs({ options: {
        bin: { type: 'string' }, out: { type: 'string' }, build: { type: 'string' }, bazel: { type: 'string' },
        offline: { type: 'boolean' }, pinned: { type: 'boolean' }
    } })
    requireCheck(values.out && values.bin && values.build && values.bazel, 'Use --out NEW_DIR --bin DIR --build DIR --bazel PATH')
    const evidence = new Evidence(values.out, values.bin)
    try {
        native(evidence, values)
    } catch (error) {
        evidence.fail(error)
    }
}

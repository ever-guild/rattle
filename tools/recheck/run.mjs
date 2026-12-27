import { appendFileSync, copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { deepStrictEqual } from 'node:assert'
import { parseArgs } from 'node:util'
import { Evidence, inventory, unchanged } from './evidence.mjs'
import { digest, elaboration, requireCheck } from './read.mjs'
import { proofList } from './profiles.mjs'

const root = resolve(import.meta.dirname, '../..')
const inputs = [
    'antt/lib', 'antt/port', 'antt/third_party', 'rattle/logic', 'rattle/antt', 'rattle/third_party',
    'x86-model/x86/antt', 'x86-model/x86-user/antt', 'x86-model/third_party',
    'tools/wasm/proofs', 'tools/contracts/model/specs', 'tvm-model/antt', 'tvm-model/consumer',
    'tvm-model/fixtures/cp0-arith-v1/add42.json', 'tvm-model/fixtures/rounding-v1.json',
    'tvm-model/profiles/cp0-arith-v1.json',
    'tvm-model/fixtures/cp0-arith-v1/vectors.json', 'tvm-model/fixtures/cp0-arith-v1/mixed.json',
    'tvm-model/schemas', 'tvm-model/sources.lock.json',
    'tools/tvm', 'tools/tolk/src/json.ts'
]
const generator = ['tvm-model/coverage.json', 'tvm-model/reference/fift/read.ts']
const wasm = 'tools/wasm/proofs'
export const projects = {
    tvm: ['tvm-model/antt', 'src'],
    'tvm-cp0': ['tvm-model/consumer', 'src'],
    'wasm-deposit': [wasm, 'src'],
    'wasm-core': [wasm + '/core', 'src'],
    'wasm-shared': [wasm + '/shared', 'src'],
    'wasm-model': [wasm + '/model', 'src'],
    'wasm-output': [wasm + '/output', 'src'],
    contracts: ['reservation', 'src'],
    'x86-complete': ['x86-model/x86/antt', 'X86'],
    'x86-user': ['x86-model/x86-user/antt', 'X86User']
}

const read = file => readFileSync(file, 'utf8')
const newFile = (file, content) => writeFileSync(file, content, { flag: 'wx' })

async function prepare(evidence, source, claims) {
    const git = (id, ...args) => evidence.run(id, 'git', args, { cwd: root }).stdout.trim()
    const revision = git('revision', 'rev-parse', '--verify', 'HEAD')
    evidence.data.revision = revision
    git('inputs', 'diff', '--exit-code', revision, '--', ...inputs, ...generator)
    const archive = join(evidence.out, 'inputs.tar')
    git('snapshot', 'archive', '--output', archive, revision, '--', ...inputs)
    evidence.data.sourceArchive = digest(archive)
    mkdirSync(source)
    evidence.run('extract', 'tar', ['-xf', archive], { cwd: source })
    evidence.stage('proof inputs')
    const tvm = join(source, projects.tvm[0])
    const { examples } = await import('../tvm/rounding.ts')
    const vectors = examples(JSON.parse(read(join(source, 'tvm-model/fixtures/rounding-v1.json'))))
    newFile(join(tvm, 'src/Reference.antt'), vectors)
    const { defaultFragmentEvidence } = await import('../tvm/lib/fragment.ts')
    newFile(join(tvm, 'src/FragmentEvidence.antt'), defaultFragmentEvidence())
    appendFileSync(join(tvm, 'src/Lib.antt'), 'pub mod Reference\npub mod FragmentEvidence\n')

    const consumer = join(source, projects['tvm-cp0'][0])
    const input = name => readFileSync(join(source, 'tvm-model/fixtures/cp0-arith-v1', name + '.json'))
    const { cp0 } = await import('./tvm.mjs')
    const corpus = cp0(input('add42'), input('vectors'), input('mixed'))
    for (const [name, text] of Object.entries(corpus.files)) {
        newFile(join(consumer, 'src', name + '.antt'), text)
        appendFileSync(join(consumer, 'src/Lib.antt'), 'pub mod ' + name + '\n')
    }
    evidence.record('tvm-cp0-request', corpus.evidence)

    const mutant = join(source, 'tvm-model/negative')
    cpSync(tvm, mutant, { recursive: true })
    const rounding = join(mutant, 'src/Rounding.antt')
    const before = read(rounding)
    const after = before.replace('positive nearest = div-nearest', 'positive nearest = λ a b h. neg (div-nearest (neg a) b h)')
    requireCheck(before !== after, 'Missing nearest rule for the negative control')
    writeFileSync(rounding, after)
    const dir = join(source, projects.contracts[0])
    mkdirSync(join(dir, 'src'), { recursive: true })
    copyFileSync(join(source, 'tools/contracts/model/specs/Lib.antt'), join(dir, 'src/Lib.antt'))
    newFile(join(dir, 'antt-project.json'), JSON.stringify({
        name: 'Reservation',
        mounts: { std: '../antt/lib', native: '../antt/lib/native', RattleGenerated: '../rattle/logic/generated' },
        'native-extensions': claims.contracts.native
    }))
    symlinkSync('../antt/lib', join(source, 'x86-model/antt.lib'))
    const paths = inventory(source)
    evidence.record('sources', paths)
    evidence.data.prepared = paths.hash
    function verify() {
        evidence.stage('input comparison')
        unchanged(paths, inventory(source), 'prepared sources')
        git('generator', 'diff', '--exit-code', revision, '--', ...inputs, ...generator)
    }
    return { verify, corpus }
}

function checkSource(evidence, source, name, claim, corpus) {
    const exactModules = corpus?.sources
    const [folder, target] = projects[name]
    const cwd = join(source, folder)
    const antt = evidence.data.tools.antt.path
    const args = ['-j', evidence.jobs, target]
    const project = JSON.parse(read(join(cwd, 'antt-project.json')))
    deepStrictEqual(project['native-extensions'], claim.native, 'Different native policy for ' + name)
    const fresh = evidence.run(name + '-fresh', antt, ['check', '--no-cache', ...args], { cwd })
    const expected = elaboration(fresh.stdout + fresh.stderr, exactModules)
    const results = []
    for (const n of [1, 2]) {
        const id = name + '-' + n
        evidence.stage(id + ' empty cache')
        const cache = join(evidence.out, id + '-cache')
        mkdirSync(cache)
        requireCheck(!readdirSync(cache).length, 'Nonempty cache')
        const log = evidence.run(id + '-export', antt, ['check', ...args], { cwd, cache })
        deepStrictEqual(elaboration(log.stdout + log.stderr, exactModules), expected, 'Different source coverage for ' + id)
        const report = evidence.check(id, claim, [cache])
        corpus?.check(report.roots)
        results.push(report)
    }
    if (name === 'tvm') {
        const log = evidence.run('negative-tie', antt,
            ['check', '--no-cache', '-j', evidence.jobs, 'src/Boundaries.antt'],
            { cwd: join(source, 'tvm-model/negative'), expected: 1 })
        requireCheck(/TypeMismatch: in `negative-tie`/.test(log.stdout + log.stderr), 'Missing refusal at negative-tie')
    }
    evidence.accept(name, ...results)
    evidence.data.checks[name].source = expected
}

export async function standalone(evidence) {
    const source = join(evidence.out, 'source')
    const claims = proofList(evidence)
    evidence.data.cache = 'One check without a cache, then two exports in separate empty directories'
    evidence.tool('antt')
    evidence.tool('antt-core')
    const { verify, corpus } = await prepare(evidence, source, claims)
    for (const name of Object.keys(projects)) {
        evidence.stage(name + ' profile')
        checkSource(evidence, source, name, claims[name], name === 'tvm-cp0' ? corpus : undefined)
    }
    verify()
    proofList(evidence)
    evidence.finish(Object.keys(projects))
}

if (import.meta.main) {
    const { values } = parseArgs({ options: { bin: { type: 'string' }, out: { type: 'string' } } })
    requireCheck(values.bin && values.out, 'Use --bin DIR --out NEW_DIR')
    const evidence = new Evidence(values.out, values.bin)
    try {
        await standalone(evidence)
    } catch (error) {
        evidence.fail(error)
    }
}

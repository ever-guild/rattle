import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CheckFailure, refusals, sources, stage } from '../consumer.ts'
import { Failure, hash, identity, model, parse, requireEvidence } from '../data.ts'
import { openBundle, publish } from '../files.ts'
import type { Checkers } from '../judgment.ts'
import { replayGetter, saveGetter } from './bundle.ts'
import { candidate, prepare } from './gate.ts'
import { archived, compare } from './references.ts'
import { profile, type Candidate, type Observation } from './types.ts'
import { request } from './validate.ts'
import { literal, mountedImages } from './witness.ts'

type Control = { id: string; stage: string; inputSha256: string; status: number; reason: string }

// Each counterexample starts with a successful execution. Bypass the
// TypeScript admission checks here so the kernel has to reject the claim.
export function controls(cases: Candidate[]) {
    const sample = (name: string) => {
        const c = cases.find((x) => x.input.case === name)
        requireEvidence(c?.outcome.kind === 'halt', 'Incomplete getter control ' + name)
        return structuredClone(c)
    }
    const { generated, wire } = mountedImages()
    const claim = (c: Candidate) => literal(c, wire(c.input.codeBocHex), wire(c.input.dataBocHex))
    const names: string[] = [],
        rows: Control[] = []
    function refuse(id: string, name: string, change: (c: Candidate, o: Observation) => void) {
        const c = sample(name),
            before = claim(c)
        requireEvidence(c.outcome.kind === 'halt', 'Expected getter observation')
        change(c, c.outcome)
        const changed = claim(c)
        requireEvidence(changed !== before, 'Inactive getter control ' + id)
        const module = 'FalseGetter' + names.length
        names.push(module)
        generated[module] = changed
        rows.push({ id, stage: 'consumer', inputSha256: hash(changed), status: 3, reason: 'TypeMismatch' })
    }
    refuse('method', 'func-supplier', (c) => {
        c.input.methodId = 71695
    })
    refuse('code', 'tolk-supplier', (c) => {
        c.input.codeBocHex = sample('func-supplier').input.codeBocHex
    })
    refuse('storage', 'func-borrower', (c) => {
        c.input.dataBocHex = sample('func-supplier').input.dataBocHex
    })
    refuse('balance', 'tolk-totals', (c) => {
        c.input.balance = String(BigInt(c.input.balance) + 1n)
    })
    refuse('rate-order', 'tolk-borrow-round', (c) => {
        const a = c.input.args
        ;[a[1], a[2]] = [a[2], a[1]]
    })
    refuse('floor', 'func-supply-round', (_, o) => {
        o.stack = ['318']
    })
    refuse('ceiling', 'tolk-borrow-round', (_, o) => {
        o.stack = ['-1']
    })
    refuse('total-order', 'func-totals', (_, o) => {
        o.stack.reverse()
    })
    refuse('helper', 'func-supplier', (c) => {
        const d = c.trace.events.find((e) => e.lookup?.key === '60')!.lookup!
        d.key = '1'
    })
    refuse('dispatcher-path', 'tolk-borrower', (c) => {
        c.trace.events[2].lookup!.path.reverse()
    })
    refuse('missing-leaf', 'func-missing', (c) => {
        const tree = c.trace.events.find((e) => e.lookup?.width === 256)!.lookup!
        tree.leaf = sample('func-supplier').trace.events.find((e) => e.lookup?.width === 256)!.lookup!.leaf
    })
    refuse('dictionary-key', 'tolk-totals', (c) => {
        c.trace.events.find((e) => e.lookup?.width === 256)!.lookup!.key = '43'
    })
    refuse('instruction', 'func-borrow-round', (c) => {
        const d = c.trace.events.find(
            (e) => typeof e.instruction !== 'string' && e.instruction.id === 'MULDIVC'
        )!.instruction
        requireEvidence(typeof d !== 'string', 'Missing division')
        d.hex = 'a984'
    })
    refuse('load-history', 'tolk-supplier', (c) => {
        c.trace.states[3].loaded = []
    })
    refuse('return-address', 'func-supplier', (c) => {
        const s = c.trace.states.find((x) => x.returns.length)!
        s.returns = [{ ...s.returns[0], bit: s.returns[0].bit + 1 }]
    })
    refuse('skipped-step', 'tolk-missing', (c) => {
        c.trace.events.splice(1, 1)
        c.trace.states.splice(2, 1)
    })
    refuse('gas', 'func-totals', (_, o) => {
        o.gasConsumed = String(BigInt(o.gasConsumed) + 75n)
        o.gasRemaining = String(BigInt(o.gasRemaining) - 75n)
    })
    // Change the executable definitions, retaining the original consumer.
    // These controls require a type error in its open theorem, even before
    // any concrete getter or its indexed artifacts are generated.
    const mutations = [
        ['price-rule', 'GetterState', 'debit s.meter (10 + n)', 'debit s.meter (11 + n)'],
        ['division-rule', 'GetterStack', '(neg (neg (x * y) / z))', '((x * y) / z)'],
        ['operand-rule', 'GetterStack', 'scaled mode x y z', 'scaled mode x z y']
    ].map(([id, name, from, to]) => {
        const file = 'antt/src/' + name + '.antt'
        const original = readFileSync(join(model, file), 'utf8')
        requireEvidence(original.split(from).length === 2, 'Ambiguous rule control ' + id)
        const changed = original.replace(from, to)
        rows.push({ id, stage: 'rule', inputSha256: hash(changed), status: 3, reason: 'TypeMismatch' })
        return { file: 'tvm-model/' + file, changed }
    })
    const base = sample('func-supplier').input
    for (const [id, body, reason] of [
        ['duplicate-key', '{"fuel":1,' + JSON.stringify(base).slice(1), 'INVALID_REQUEST'],
        [
            'other-state',
            JSON.stringify({ ...base, dataBocHex: sample('func-borrower').input.dataBocHex }),
            'UNSUPPORTED_PROFILE'
        ],
        ['other-argument', JSON.stringify({ ...base, args: ['43'] }), 'INVALID_REQUEST']
    ]) {
        try {
            request(body)
        } catch (e) {
            if (!(e instanceof Failure && e.status === 2 && e.code === reason)) throw e
            rows.push({ id, stage: 'request', inputSha256: hash(body), status: 2, reason })
            continue
        }
        throw new Failure(4, 'CONTROL_ACCEPTED', id)
    }
    const proposal = sample('tolk-borrow-round')
    const pair = archived(proposal.input)!
    const lean = JSON.parse(pair.runs[0].lean.stdout)
    lean.steps[0].site.word = '0'
    pair.runs[0].lean.stdout = JSON.stringify(lean)
    const mismatch = compare(proposal, pair)
    requireEvidence(
        mismatch.comparison === 'mismatch' && mismatch.firstDifference?.path === '/steps/0/site',
        'Missed changed Lean instruction'
    )
    rows.push({
        id: 'runner-word',
        stage: 'reference',
        inputSha256: identity(pair),
        status: 4,
        reason: '/steps/0/site'
    })
    const malformed = archived(proposal.input)!
    malformed.runs[0].fift.stdout = ''
    requireEvidence(compare(proposal, malformed).comparison === 'incomplete', 'Accepted missing Fift output')
    rows.push({
        id: 'runner-incomplete',
        stage: 'reference',
        inputSha256: identity(malformed),
        status: 5,
        reason: 'incomplete'
    })
    const prefix = candidate({ ...base, fuel: 4 })
    requireEvidence(prefix.outcome.kind === 'cutoff', 'Expected a live getter cutoff')
    rows.push({ id: 'cutoff', stage: 'run', inputSha256: identity(prefix), status: 5, reason: 'fuel' })
    requireEvidence(proposal.outcome.kind === 'halt', 'Expected a getter terminal')
    const wrong = { ...proposal.outcome, stack: ['-1'] }
    rows.push({
        id: 'reindexed',
        stage: 'verify',
        inputSha256: identity(wrong),
        status: 3,
        reason: 'TypeMismatch'
    })
    return {
        generated,
        names,
        mutations,
        prefix,
        proposal,
        wrong,
        report: { schema: 'tvm.getter-controls.v1', profile, controls: rows }
    }
}

export function checkControls(cases: Candidate[], tools: Checkers) {
    const { generated, names, mutations, prefix, proposal, wrong, report } = controls(cases)
    const { files } = sources([])
    for (const { file, changed } of mutations) {
        stage(new Map(files).set(file, Buffer.from(changed)), {}, (dir, audit) => {
            try {
                refusals(dir, tools.checker, ['GetterEffects'])
            } finally {
                audit('consumer')
            }
        })
    }
    stage(files, generated, (dir, audit) => {
        try {
            refusals(dir, tools.checker, names)
        } finally {
            audit('consumer')
        }
    })
    const scratch = mkdtempSync(join(tmpdir(), 'getter-negative-'))
    try {
        const prove = (c: Candidate) =>
            saveGetter(scratch, 'prove', Buffer.from(JSON.stringify(c.input)), tools)
        const cut = prove(prefix)
        requireEvidence(
            cut.status === 5 &&
                cut.proof === 'inconclusive' &&
                cut.traceVerification === 'checked' &&
                cut.coreRecheck === 'checked',
            'Cutoff was not checked as a getter prefix'
        )
        const good = prove(proposal)
        requireEvidence(
            good.status === 0 && good.comparison === 'matched',
            'Missing positive rounding control'
        )
        const { expected, records } = openBundle(good.bundle, good.indexSha256)
        const data = Object.fromEntries(expected.map((n, i) => [n, parse(records[i])])) as Record<
            string,
            Record<string, unknown>
        >
        // Recreate even the statement and generated module fingerprints.
        // The new external pin is internally consistent but the quotient is false.
        Object.assign(data['proof.json'], prepare([{ ...proposal, outcome: wrong }]).statement)
        data['report.json'].proofSha256 = identity(data['proof.json'])
        const { bundle, indexSha256: pin } = publish(scratch, 'tvm.index.v1', {
            ...data,
            'observation.json': wrong
        })
        let refused = false
        try {
            replayGetter(bundle, pin, openBundle(bundle, pin))
        } catch (e) {
            if (!(e instanceof Failure && e.status === 5 && e.message.includes('observation.json'))) throw e
            refused = true
        }
        requireEvidence(refused, 'Replay accepted a different quotient')
        try {
            replayGetter(bundle, pin, openBundle(bundle, pin), undefined, tools)
        } catch (e) {
            if (e instanceof CheckFailure && e.status === 3 && e.message.includes('TypeMismatch'))
                return report
            throw e
        }
        throw new Failure(4, 'CONTROL_ACCEPTED', 'Verified a different quotient')
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
}

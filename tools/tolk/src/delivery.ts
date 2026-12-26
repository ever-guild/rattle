import { Cell } from '@ton/core'
import { mkdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { canonical } from './abi.ts'
import { active, cell, deliveryInput, field, holds, single, type DeliveryInput } from './delivery-input.ts'
import { deliveryPlan, type Event } from './delivery-queue.ts'
import { header, identify, linkDeliveries, type Receipt } from './delivery-links.ts'
import { parseUnique } from './json.ts'
import { base, digest, json, save, sha } from './proof.ts'
import { runActon } from './snapshot-acton.ts'
import { outgoingCells } from './snapshot-forward.ts'
import { checkClock, shardMetadata } from './snapshot-history.ts'
import { local, validSteps } from './snapshot-input.ts'
import { validateSteps } from './snapshot-trace.ts'
import { ToolError } from './types.ts'

type Capture = ReturnType<typeof runActon>
type Bundle = { input: DeliveryInput; configBoc: string; captures: Omit<Capture, 'configBoc'>[] }
const damaged = (message: string): never => {
    throw new ToolError(5, 'DELIVERY_EVIDENCE', message)
}

type Progress = {
    shards: Cell[]
    observed: Receipt[]
    captures: Capture[]
    steps: unknown[]
    sent: Map<string, Cell>
    clocks: Map<string, number>
    clock: number
    effective?: string
    reason?: string
    observations: number
    failed?: string
}

function execution(input: DeliveryInput, saved?: Capture[]) {
    const { emulator, invariant, accounts } = input
    const config = input.config ? cell(input.config) : undefined
    const start: Progress = {
        shards: accounts.map((a) => cell(a.shardAccount)),
        observed: [],
        captures: [],
        steps: [],
        sent: new Map(),
        clocks: new Map(),
        clock: emulator.clock,
        observations: 0
    }
    const addresses = start.shards.map((x) => active(x).address)
    const values = (shards: Cell[]) =>
        Object.fromEntries(
            accounts.map((a, i) => {
                const v = field(a, shards[i])
                return [v.path, v.value]
            })
        )
    const initial = values(start.shards)
    const pins = json(join(base, 'fixtures/baseline.json'))
    function check(
        state: Progress,
        id: string,
        before: Record<string, string>,
        after: Record<string, string>
    ) {
        if (invariant.precondition && !holds(before, invariant.precondition)) return
        state.observations++
        if (!holds(after, invariant.assertion)) state.failed ??= id
    }
    function advance(prior: Progress, event: Event) {
        const { id } = event
        const { steps } = prior
        const stop = (reason: string) => ({ state: { ...prior, reason }, stopped: true })
        const envelope = 'input' in event ? cell(event.input) : prior.sent.get(event.from + '/' + event.index)
        if (!envelope) return stop('missing send')
        const message = header(envelope)
        const i = addresses.indexOf(message.dest)
        if (i < 0) return stop('recipient outside the schedule')
        const available = 'input' in event ? emulator.clock : prior.clocks.get(event.from)!
        const clock = Math.max(prior.clock, available + (event.delay ?? 0))
        if (clock > 0xffffffff) throw new ToolError(2, 'DELIVERY_CLOCK', id)
        const account = accounts[i],
            before = prior.shards[i],
            previous = values(prior.shards)
        const c = single(account, before, envelope, clock, config)
        checkClock(c, clock)
        const capture = saved ? saved[steps.length] : runActon(c, emulator)
        if (!capture) damaged('Missing capture ' + id)
        const { metadata } = capture
        if (
            !metadata ||
            typeof metadata.version !== 'string' ||
            !validSteps(capture.steps) ||
            capture.steps.length !== 1
        )
            damaged('Emulator metadata or steps ' + id)
        const actual = cell(capture.configBoc)
        const configHash = actual.hash().toString('hex')
        const effective = prior.effective ?? configHash
        if (
            sha(Buffer.from(capture.configBoc, 'base64')) !== capture.configSha256 ||
            effective !== configHash ||
            (config && !config.equals(actual)) ||
            metadata.actonSha256 !== pins.actonSha256 ||
            !metadata.version.startsWith('acton ' + emulator.acton + ' ') ||
            canonical(metadata) !==
                canonical({
                    version: metadata.version,
                    actonSha256: pins.actonSha256,
                    ...shardMetadata(c, before, clock),
                    configHash,
                    executionLt: capture.steps.map((s) => s.lt)
                })
        )
            damaged('Emulator metadata ' + id)
        const [boundary] = validateSteps(c, capture.steps, emulator)
        const raw = capture.steps[0]
        const transaction = cell(raw.raw_transaction)
        const shards = [...prior.shards]
        shards[i] = cell(raw.shard_account)
        const v = field(account, shards[i])
        const receipt: Receipt = {
            event: id,
            transaction,
            role: 'role' in event ? event.role : undefined,
            field: { path: v.path, before: previous[v.path], after: v.value }
        }
        const sent = new Map<number, ReturnType<typeof header>>()
        const state: Progress = {
            ...prior,
            shards,
            clock,
            effective,
            sent: new Map(prior.sent),
            observed: [...prior.observed, receipt],
            captures: [...prior.captures, capture],
            clocks: new Map(prior.clocks).set(id, clock),
            steps: [...steps]
        }
        for (const [index, root] of outgoingCells(transaction)) {
            state.sent.set(id + '/' + index, root)
            sent.set(index, header(root))
        }
        const after = values(shards)
        if (invariant.scope === 'each') check(state, id, previous, after)
        state.steps.push({
            ...identify(receipt),
            account: account.id,
            message,
            time: clock,
            delay: clock - available,
            exit: boundary.exit,
            phases: boundary.phases,
            post: boundary.post.hash().toString('hex'),
            shard: shards[i].hash().toString('hex'),
            state: after,
            field: receipt.field
        })
        return { state, sent }
    }
    function finish({ order, state }: { order: string[]; state: Progress }) {
        const { steps, observed, captures, effective } = state
        const reason = state.reason ?? (steps.length < order.length ? 'step limit' : undefined)
        if (saved && saved.length !== steps.length) damaged('Unused captures')
        const links = linkDeliveries(observed)
        const pending = links
            .filter((link) => link.delivery === 'unconfirmed')
            .map((link) => ({ event: link.sender.event, index: link.index, ...link.message }))
        const final = values(state.shards)
        if (invariant.scope === 'final' && !reason) check(state, 'final', initial, final)
        const { observations, failed } = state
        return {
            captures,
            result: {
                order,
                steps,
                links,
                initial,
                final,
                pending,
                configHash: effective,
                status: reason ? 'interrupted' : 'completed',
                reason,
                firstPending: order[steps.length],
                invariant: {
                    property: invariant,
                    observations,
                    firstFailure: failed,
                    method: 'finite-observation',
                    outcome: failed ? 'COUNTEREXAMPLE' : 'UNKNOWN',
                    result: failed ? 'violated' : reason || !observations ? 'incomplete' : 'matched',
                    scope: 'selected deliveries only'
                }
            }
        }
    }
    return {
        start,
        stepLimit: input.limits.steps,
        advance,
        finish,
        violated: (state: Progress) => !saved && Boolean(state.failed),
        header: (input: string) => header(cell(input))
    }
}
function searchError(e: unknown) {
    const code = e instanceof ToolError ? e.code : 'TOOL_FAILURE'
    const message = (e instanceof ToolError ? e.message : String(e)) || code
    return { code, message }
}
export function delivery(report: Record<string, any>, path: string, dir: string, expected?: string) {
    const project = process.cwd()
    const file = local(project, path, expected ? 5 : 2)
    const source = readFileSync(file)
    if (expected && sha(source) !== expected) damaged('Bundle digest')
    let parsed: unknown
    try {
        parsed = parseUnique(source.toString())
    } catch (e) {
        throw new ToolError(expected ? 5 : 2, 'DELIVERY_INPUT', String(e))
    }
    const bundle = expected ? (parsed as Bundle) : undefined
    const input = deliveryInput(bundle ? bundle.input : parsed)
    if (
        expected &&
        (!input.order || !Array.isArray(bundle?.captures) || typeof bundle.configBoc !== 'string')
    )
        damaged('Expected one saved schedule')
    report.profile = input.profile
    const run = execution(
        input,
        bundle?.captures.map((c) => ({ ...c, configBoc: bundle.configBoc }))
    )
    const plan = deliveryPlan(input.events, input.limits.schedules, input.order, run)
    const schedules = []
    let completed = 0,
        failure: string | undefined,
        error: unknown = plan.error
    for (const [i, schedule] of plan.schedules.entries()) {
        try {
            const { order } = schedule
            const { captures, result } = run.finish(schedule)
            const name = bundle ? file : join(dir, i + 1 + '-delivery.json')
            if (!bundle) {
                mkdirSync(dir, { recursive: true, mode: 0o700 })
                const configBoc = captures[0].configBoc
                const limits =
                    result.reason === 'step limit' && captures.length < input.limits.steps
                        ? { ...input.limits, steps: captures.length }
                        : input.limits
                save(name, {
                    input: { ...input, order, limits },
                    configBoc,
                    captures: captures.map(({ metadata, steps, configSha256 }) => ({
                        metadata,
                        steps,
                        configSha256
                    }))
                })
            }
            const replay =
                'rattle-tolk replay ' +
                relative(project, name) +
                ' --bundle-sha256 ' +
                digest(name) +
                ' --json'
            if (!bundle && !i) {
                report.bundle = relative(project, name)
                report.bundleSha256 = digest(name)
            }
            if (result.status === 'completed') completed++
            if (result.invariant.firstFailure) failure ??= result.invariant.firstFailure
            schedules.push({ ...result, replay })
        } catch (e) {
            error ??= e
            break
        }
    }
    if (error !== undefined && !schedules.length) throw error
    const total = error !== undefined ? null : plan.total
    const search = error !== undefined ? { ...plan.search, error: searchError(error) } : plan.search
    report.schedules = schedules
    report.scheduleCoverage = {
        scope: plan.scope,
        search,
        total,
        selected: schedules.length,
        completed,
        interrupted: schedules.length - completed,
        untested: total === null ? { known: false, count: null } : { known: true, count: total - completed },
        outsidePlan: 'unknown'
    }
    if (failure) throw new ToolError(4, 'DELIVERY_INVARIANT', failure)
    if (error !== undefined) throw error
    if (plan.search.exhausted)
        throw new ToolError(
            5,
            'DELIVERY_SEARCH_LIMIT',
            'Search stopped after ' + plan.search.attempts + ' delivery attempts'
        )
    const incomplete = schedules.find((row) => row.invariant.result === 'incomplete')
    if (incomplete)
        throw new ToolError(5, 'DELIVERY_INCOMPLETE', incomplete.reason ?? 'Precondition never held')
    report.traceCheck = 'matched'
}

import { Cell } from '@ton/core'
import { mkdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { canonical } from './abi.ts'
import { active, cell, deliveryInput, field, holds, single, type DeliveryInput } from './delivery-input.ts'
import { deliveryPlan } from './delivery-queue.ts'
import { header, identify, linkDeliveries, type Receipt } from './delivery-links.ts'
import { parseUnique } from './json.ts'
import { base, digest, json, save, sha } from './proof.ts'
import { runActon } from './snapshot-acton.ts'
import { outgoingCells } from './snapshot-forward.ts'
import { checkClock, shardMetadata } from './snapshot-history.ts'
import { local } from './snapshot-input.ts'
import { validateSteps } from './snapshot-trace.ts'
import { ToolError } from './types.ts'

type Capture = ReturnType<typeof runActon>
type Bundle = { input: DeliveryInput; configBoc: string; captures: Omit<Capture, 'configBoc'>[] }
const damaged = (message: string): never => {
    throw new ToolError(5, 'DELIVERY_EVIDENCE', message)
}

function schedule(input: DeliveryInput, order: string[], saved?: Capture[]) {
    const { emulator, invariant, accounts } = input
    const config = input.config ? cell(input.config) : undefined
    const shards = accounts.map((a) => cell(a.shardAccount))
    const addresses = shards.map((x) => active(x).address)
    const events = new Map(input.events.map((e) => [e.id, e]))
    const state = () =>
        Object.fromEntries(
            accounts.map((a, i) => {
                const v = field(a, shards[i])
                return [v.path, v.value]
            })
        )
    const initial = state()
    const observed: Receipt[] = [],
        captures: Capture[] = [],
        steps: unknown[] = []
    const sent = new Map<string, Cell>(),
        clocks = new Map<string, number>()
    let clock = emulator.clock,
        reason: string | undefined,
        observations = 0,
        failed: string | undefined
    let effective: string | undefined
    const pins = json(join(base, 'fixtures/baseline.json'))
    function check(id: string, before: Record<string, string>, after: Record<string, string>) {
        if (invariant.precondition && !holds(before, invariant.precondition)) return
        observations++
        if (!holds(after, invariant.assertion)) failed ??= id
    }
    for (const id of order) {
        if (steps.length >= input.limits.steps) {
            reason = 'step limit'
            break
        }
        const event = events.get(id)!
        const envelope = 'input' in event ? cell(event.input) : sent.get(event.from + '/' + event.index)
        if (!envelope) {
            reason = 'missing send'
            break
        }
        const message = header(envelope)
        const i = addresses.indexOf(message.dest)
        if (i < 0) {
            reason = 'recipient outside the schedule'
            break
        }
        const available = 'input' in event ? emulator.clock : clocks.get(event.from)!
        clock = Math.max(clock, available + (event.delay ?? 0))
        if (clock > 0xffffffff) throw new ToolError(2, 'DELIVERY_CLOCK', id)
        const account = accounts[i],
            before = shards[i],
            prior = state()
        const c = single(account, before, envelope, clock, config)
        checkClock(c, clock)
        const capture = saved ? saved[steps.length] : runActon(c, emulator)
        if (!capture) damaged('Missing capture ' + id)
        const actual = cell(capture.configBoc)
        const configHash = actual.hash().toString('hex')
        effective ??= configHash
        const { metadata } = capture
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
        shards[i] = cell(raw.shard_account)
        const v = field(account, shards[i])
        const receipt: Receipt = {
            event: id,
            transaction,
            role: 'role' in event ? event.role : undefined,
            field: { path: v.path, before: prior[v.path], after: v.value }
        }
        const messages = outgoingCells(transaction)
        for (const [index, root] of messages) sent.set(id + '/' + index, root)
        observed.push(receipt)
        clocks.set(id, clock)
        captures.push(capture)
        const after = state()
        if (invariant.scope === 'each') check(id, prior, after)
        steps.push({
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
    }
    if (saved && saved.length !== steps.length) damaged('Unused captures')
    const links = linkDeliveries(observed)
    const pending = links
        .filter((link) => link.delivery === 'unconfirmed')
        .map((link) => ({ event: link.sender.event, index: link.index, ...link.message }))
    if (invariant.scope === 'final' && !reason) check('final', initial, state())
    return {
        captures,
        result: {
            order,
            steps,
            links,
            initial,
            final: state(),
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
    if (expected && (!input.order || !Array.isArray(bundle?.captures))) damaged('Expected one saved schedule')
    report.profile = input.profile
    const plan = deliveryPlan(input.events, input.limits.schedules, input.order)
    const schedules = []
    let completed = 0,
        failure: string | undefined
    if (!bundle) mkdirSync(dir, { recursive: true, mode: 0o700 })
    for (const [i, order] of plan.orders.entries()) {
        const { captures, result } = schedule(
            input,
            order,
            bundle?.captures.map((c) => ({ ...c, configBoc: bundle.configBoc }))
        )
        const name = bundle ? file : join(dir, i + 1 + '-delivery.json')
        if (!bundle) {
            const configBoc = captures[0].configBoc
            save(name, {
                input: { ...input, order },
                configBoc,
                captures: captures.map(({ metadata, steps, configSha256 }) => ({
                    metadata,
                    steps,
                    configSha256
                }))
            })
        }
        const replay =
            'rattle-tolk replay ' + relative(project, name) + ' --bundle-sha256 ' + digest(name) + ' --json'
        if (!bundle && !i) {
            report.bundle = relative(project, name)
            report.bundleSha256 = digest(name)
        }
        if (result.status === 'completed') completed++
        if (result.invariant.firstFailure) failure ??= result.invariant.firstFailure
        schedules.push({ ...result, replay })
    }
    report.schedules = schedules
    report.scheduleCoverage = {
        scope: plan.scope,
        total: plan.total,
        selected: schedules.length,
        completed,
        interrupted: schedules.length - completed,
        untested: { known: true, count: plan.total - completed },
        outsidePlan: 'unknown'
    }
    if (failure) throw new ToolError(4, 'DELIVERY_INVARIANT', failure)
    report.traceCheck = schedules.every((row) => row.invariant.result === 'matched')
        ? 'matched'
        : 'incomplete'
}

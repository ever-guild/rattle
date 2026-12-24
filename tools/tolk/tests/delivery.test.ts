import test from 'node:test'
import { Ajv2020 } from 'ajv/dist/2020.js'
import reportSchema from '../schemas/report.schema.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Address, beginCell, Cell, storeMessage, storeShardAccount } from '@ton/core'
import { json, save, sha } from '../src/proof.ts'
import { deliveryPlan, type Event } from '../src/delivery-queue.ts'
import { linkDeliveries } from '../src/delivery-links.ts'

const clock = 1750000000
const address = (n: number) => new Address(0, Buffer.alloc(32, n))
const original = (destination: number, kind: number, delta: number, lt = 1) =>
    beginCell()
        .store(
            storeMessage({
                info: {
                    type: 'internal',
                    src: address(1),
                    dest: address(destination),
                    value: { coins: 100000000n },
                    bounce: true,
                    bounced: false,
                    ihrDisabled: true,
                    ihrFee: 0n,
                    forwardFee: 0n,
                    createdAt: clock,
                    createdLt: BigInt(lt)
                },
                body: beginCell().storeUint(0x41444431, 32).storeUint(kind, 8).storeUint(delta, 32).endCell()
            })
        )
        .endCell()
        .toBoc()
        .toString('base64')

function fixture(t: test.TestContext) {
    const cwd = mkdtempSync(join(tmpdir(), 'two counters '))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    execFileSync('acton', ['new', 'fixture', '--template', 'empty', '--name', 'fixture'], { cwd })
    const root = join(cwd, 'fixture')
    cpSync('examples/single/Acton.toml', join(root, 'Acton.toml'))
    cpSync('tests/fixtures/delivery', join(root, 'contracts'), { recursive: true })
    execFileSync('acton', ['build', '--output-boc', 'build/boc'], { cwd: root })
    const code = Cell.fromBoc(readFileSync(join(root, 'build/boc/Counter.boc')))[0]
    const accounts = [2, 3].map((n) => {
        const data = beginCell()
            .storeAddress(address(5 - n))
            .storeUint(0, 32)
            .endCell()
        const shardAccount = beginCell()
            .store(
                storeShardAccount({
                    lastTransactionHash: 0n,
                    lastTransactionLt: 0n,
                    account: {
                        addr: address(n),
                        storageStats: {
                            used: { cells: 4n, bits: 800n },
                            storageExtra: null,
                            lastPaid: clock
                        },
                        storage: {
                            lastTransLt: 0n,
                            balance: { coins: 1000000000n },
                            state: { type: 'active', state: { code, data } }
                        }
                    }
                })
            )
            .endCell()
            .toBoc()
            .toString('base64')
        return { id: n === 2 ? 'a' : 'b', shardAccount, field: { name: 'amount', offset: 267, width: 32 } }
    })
    const events: Event[] = [
        { id: 'start', input: original(2, 1, 7) },
        { id: 'other', input: original(3, 0, 9, 2) },
        { id: 'request', from: 'start', index: 0, role: 'request', after: ['other'] },
        { id: 'reply', from: 'request', index: 0, role: 'return', delay: 30 }
    ]
    const input = {
        schema: 1,
        profile: 'ton-delivery-v1',
        emulator: { clock, seed: '42', acton: '1.2.1' },
        accounts,
        events,
        limits: { steps: 4, schedules: 8 },
        invariant: {
            id: 'two_credits',
            scope: 'final',
            assertion: { path: '/a/amount', op: 'eq', value: '14' }
        }
    }
    function cli(args: string[], status = 0) {
        const r = spawnSync(process.execPath, [resolve('src/cli.ts'), ...args, '--json'], {
            encoding: 'utf8',
            cwd,
            env: { ...process.env, ...(args[0] === 'replay' ? { PATH: '' } : {}) }
        })
        assert.equal(r.status, status, r.stderr + r.stdout.slice(-1500))
        return JSON.parse(r.stdout)
    }
    function run(status = 0) {
        save(join(cwd, 'delivery.json'), input)
        return cli(['snapshot', 'delivery', '--manifest', 'delivery.json'], status)
    }
    return { cwd, input, cli, run }
}

test('Reject a delivery before the last storage payment even without a configuration', (t) => {
    const { input, run } = fixture(t)
    input.emulator.clock = clock - 1
    const report = run(5)
    assert.equal(report.error.code, 'SNAPSHOT_ACCOUNT')
    assert.match(report.error.message, /lastPaid exceeds clock/)
    assert.equal(report.schedules, undefined)
})

test('Two saved counters follow the original request and delayed reply in both orders', (t) => {
    const { cwd, input, run, cli } = fixture(t)
    const pinned = json('tests/fixtures/delivery/one.json')
    assert.deepEqual(pinned, { ...input, order: ['other', 'start', 'request', 'reply'] })
    const report = run()
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    assert.equal(valid(report), true, JSON.stringify(valid.errors))
    for (const field of ['bindings', 'versionSelection', 'crossVersion']) {
        assert.equal(valid({ ...report, [field]: {} }), false, field)
    }
    const invalid = structuredClone(report)
    invalid.schedules[0].invariant.outcome = 'PROVED'
    assert.equal(valid(invalid), false)
    assert.equal(report.scheduleCoverage.total, 2)
    assert.equal(report.scheduleCoverage.completed, 2)
    assert.deepEqual(
        report.schedules.map((s: { order: string[] }) => s.order),
        [
            ['start', 'other', 'request', 'reply'],
            ['other', 'start', 'request', 'reply']
        ]
    )
    for (const result of report.schedules) {
        assert.deepEqual(result.final, { '/a/amount': '14', '/b/amount': '16' })
        assert.equal(result.steps.at(-1).time, clock + 30)
        assert.equal(result.steps.at(-1).delay, 30)
        assert.equal(result.pending.length, 0)
        assert.equal(result.links.length, 2)
        assert.equal(result.links[0].delivery, 'confirmed')
        assert.equal(result.links[0].message.hash, result.steps[2].message.hash)
        assert.equal(result.links[0].recipient.hash, result.steps[2].hash)
        assert.equal(result.links[1].returned, true)
        assert.equal(result.links[1].field.changed, true)
        assert.equal(result.invariant.result, 'matched')
        assert.equal(result.invariant.outcome, 'UNKNOWN')
    }
    const selected = report.schedules[1]
    const replay = cli(selected.replay.split(' ').slice(1, -1))
    assert.equal(valid(replay), true, JSON.stringify(valid.errors))
    assert.deepEqual(replay.schedules, [selected])
    assert.equal(replay.scheduleCoverage.scope, 'single-order')
    const file = join(cwd, report.bundle)
    const standalone = json(file)
    const missing = { ...standalone, captures: standalone.captures.slice(0, 2) }
    save(file, missing)
    assert.equal(
        cli(['replay', report.bundle, '--bundle-sha256', sha(readFileSync(file))], 5).error.code,
        'DELIVERY_EVIDENCE'
    )
    assert.equal(
        cli(['replay', report.bundle, '--bundle-sha256', report.bundleSha256], 5).error.code,
        'DELIVERY_EVIDENCE'
    )
    standalone.input.order = ['reply', 'start', 'other', 'request']
    save(file, standalone)
    assert.equal(
        cli(['replay', report.bundle, '--bundle-sha256', sha(readFileSync(file))], 2).error.code,
        'DELIVERY_ORDER'
    )
    input.limits.steps = 2
    const short = run()
    assert.equal(short.scheduleCoverage.interrupted, 2)
    assert.deepEqual(short.scheduleCoverage.untested, { known: true, count: 2 })
    assert.equal(short.schedules[0].firstPending, 'request')
    assert.equal(short.schedules[0].links[0].delivery, 'unconfirmed')
    assert.equal(short.schedules[0].links[0].sender.hash, report.schedules[0].links[0].sender.hash)
    assert.equal(short.schedules[0].invariant.result, 'incomplete')
})

test('Message identity includes the header and repeated receipts count once', (t) => {
    const { cwd, input, run } = fixture(t)
    input.events = [
        { id: 'start', input: original(2, 4, 5) },
        { id: 'first', from: 'start', index: 0, role: 'notification' },
        { id: 'second', from: 'start', index: 1, role: 'notification', after: ['first'] }
    ]
    input.invariant.assertion = { path: '/b/amount', op: 'eq', value: '10' }
    const report = run(),
        result = report.schedules[0]
    const [a, b] = result.links
    assert.equal(a.message.body, b.message.body)
    assert.notEqual(a.message.hash, b.message.hash)
    assert.deepEqual([a.index, b.index], [0, 1])
    assert.equal(a.notification, true)
    assert.equal(a.returned, false)
    const saved = json(join(cwd, report.bundle))
    const rows = result.steps.map(
        (s: { event: string; field: { path: string; before: string; after: string } }, i: number) => ({
            ...s,
            transaction: Cell.fromBase64(saved.captures[i].steps[0].raw_transaction)
        })
    )
    assert.equal(linkDeliveries([...rows, rows[2]]).filter((x) => x.delivery === 'confirmed').length, 2)
    const partial = linkDeliveries(rows.slice(0, 2))
    assert.equal(partial[0].delivery, 'confirmed')
    assert.equal(partial[1].delivery, 'unconfirmed')
    assert.equal(partial[1].recipient, undefined)
})

test('The bounce flag requests a return, the bounced flag identifies one', (t) => {
    const { input, run } = fixture(t)
    input.events = [
        { id: 'start', input: original(2, 5, 7) },
        { id: 'reject', from: 'start', index: 0, role: 'request' },
        { id: 'bounce', from: 'reject', index: 0, role: 'return' }
    ]
    input.invariant.assertion.value = '107'
    const result = run().schedules[0]
    assert.equal(result.links[0].message.bounce, true)
    assert.equal(result.links[0].message.bounced, false)
    assert.deepEqual(result.links[0].compute, { success: false, exit: 409 })
    assert.equal(result.links[0].field.changed, false)
    assert.equal(result.links[1].message.bounce, false)
    assert.equal(result.links[1].message.bounced, true)
    assert.equal(result.links[1].returned, true)
    assert.deepEqual(result.final, { '/a/amount': '107', '/b/amount': '0' })
    assert.deepEqual(result.pending, [])
    input.invariant.assertion.value = '7'
    const bad = run(4)
    assert.equal(bad.schedules[0].invariant.outcome, 'COUNTEREXAMPLE')
})

test('The delivery plan counts unselected orders without executing them', () => {
    const events = [
        { id: 'a', input: 'a' },
        { id: 'b', input: 'b' },
        { id: 'reply', from: 'a', index: 0, role: 'return' as const }
    ]
    const plan = deliveryPlan(events, 1)
    assert.equal(plan.total, 3)
    assert.equal(plan.orders.length, 1)
    assert.throws(() => deliveryPlan(events, 1, ['reply', 'a', 'b']), /Unexpected delivery/)
    assert.throws(() => deliveryPlan([...events, { ...events[2], id: 'copy' }], 1), /Duplicate receipt/)
    assert.throws(() => deliveryPlan([{ id: 'a', input: 'a', after: ['a'] }], 1), /Cyclic/)
})

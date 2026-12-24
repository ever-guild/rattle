import { Cell, loadMessage, loadShardAccount } from '@ton/core'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { ToolError } from './types.ts'
import { sha } from './proof.ts'
import type { Emulator, LoadedCase } from './snapshot-types.ts'
import type { Event } from './delivery-queue.ts'
import { header } from './delivery-links.ts'
import { checkReferences } from './snapshot-history.ts'

type Account = { id: string; shardAccount: string; field: { name: string; offset: number; width: number } }
type Condition = { path: string; op: 'eq' | 'lte' | 'gte'; value: string }
export type DeliveryInput = {
    schema: 1
    profile: 'ton-delivery-v1'
    emulator: Emulator
    config?: string
    accounts: Account[]
    events: Event[]
    order?: string[]
    limits: { steps: number; schedules: number }
    invariant: { id: string; scope: 'each' | 'final'; precondition?: Condition; assertion: Condition }
}

const name = { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9_-]*$' }
const text = { type: 'string', minLength: 1 }
const uint = (maximum: number, minimum = 0) => ({ type: 'integer', minimum, maximum })
const object = (properties: Record<string, unknown>, optional: string[] = []) => ({
    type: 'object',
    additionalProperties: false,
    properties,
    required: Object.keys(properties).filter((x) => !optional.includes(x))
})
const list = (items: object, maxItems: number) => ({ type: 'array', minItems: 1, maxItems, items })
const common = { id: name, delay: uint(0xffffffff), after: list(name, 12) }
const condition = object({
    path: text,
    op: { enum: ['eq', 'lte', 'gte'] },
    value: { type: 'string', pattern: '^(0|[1-9][0-9]{0,77})$' }
})
const valid = new Ajv2020().compile<DeliveryInput>(
    object(
        {
            schema: { const: 1 },
            profile: { const: 'ton-delivery-v1' },
            emulator: object({
                acton: { const: '1.2.1' },
                clock: uint(0xffffffff, 1),
                seed: { type: 'string', pattern: '^(0|[1-9][0-9]{0,77})$' }
            }),
            config: text,
            accounts: {
                ...list(
                    object({
                        id: name,
                        shardAccount: text,
                        field: object({ name, offset: uint(1022), width: uint(256, 1) })
                    }),
                    2
                ),
                minItems: 2
            },
            events: list(
                {
                    oneOf: [
                        object({ ...common, input: text }, ['after', 'delay']),
                        object(
                            {
                                ...common,
                                from: name,
                                index: uint(32767),
                                role: { enum: ['request', 'notification', 'return'] }
                            },
                            ['after', 'delay']
                        )
                    ]
                },
                12
            ),
            order: list(name, 12),
            limits: object({ steps: uint(12, 1), schedules: uint(64, 1) }),
            invariant: object(
                {
                    id: name,
                    scope: { enum: ['each', 'final'] },
                    precondition: condition,
                    assertion: condition
                },
                ['precondition']
            )
        },
        ['config', 'order']
    )
)

export function deliveryInput(value: unknown) {
    if (!valid(value)) throw new ToolError(2, 'DELIVERY_INPUT', JSON.stringify(valid.errors))
    if (BigInt(value.emulator.seed) >= 1n << 256n) throw new ToolError(2, 'SNAPSHOT_RANGE', 'seed')
    const paths = new Set(value.accounts.map((a) => '/' + a.id + '/' + a.field.name))
    for (const cond of [value.invariant.precondition, value.invariant.assertion]) {
        if (cond && !paths.has(cond.path)) throw new ToolError(2, 'DELIVERY_FIELD', cond.path)
    }
    const addresses = value.accounts.map((account) => active(cell(account.shardAccount)).address)
    if (addresses[0] === addresses[1] || value.accounts[0].id === value.accounts[1].id)
        throw new ToolError(2, 'DELIVERY_INPUT', 'Expected distinct account IDs and addresses')
    const inputs = new Set<string>()
    for (const event of value.events) {
        if (!('input' in event)) continue
        const msg = header(cell(event.input))
        if (
            msg.bounced ||
            addresses.includes(msg.src) ||
            !addresses.includes(msg.dest) ||
            inputs.has(msg.hash)
        )
            throw new ToolError(2, 'DELIVERY_INPUT', 'Unexpected initial message ' + event.id)
        inputs.add(msg.hash)
    }
    return value
}
export function cell(input: string) {
    try {
        const bytes = Buffer.from(input, 'base64')
        const roots = Cell.fromBoc(bytes)
        if (roots.length === 1 && bytes.toString('base64') === input) return roots[0]
    } catch {
        /* Report a malformed cell together with a wrong root count */
    }
    throw new ToolError(2, 'DELIVERY_INPUT', 'Expected one base64 BoC root')
}
export function active(before: Cell) {
    const s = before.beginParse(),
        a = loadShardAccount(s).account
    s.endParse()
    if (
        !a ||
        a.addr.workChain !== 0 ||
        a.storage.balance.other ||
        a.storage.state.type !== 'active' ||
        !a.storage.state.state.code ||
        !a.storage.state.state.data ||
        a.storage.state.state.libraries?.size
    )
        throw new ToolError(2, 'DELIVERY_ACCOUNT', 'Expected an active basechain account')
    checkReferences([a.storage.state.state.code, a.storage.state.state.data])
    return {
        code: a.storage.state.state.code,
        data: a.storage.state.state.data,
        address: a.addr.toRawString(),
        balance: String(a.storage.balance.coins)
    }
}
export function field(account: Account, shard: Cell) {
    const { offset, width, name } = account.field
    const { data } = active(shard)
    if (offset + width > data.bits.length) throw new ToolError(5, 'DELIVERY_FIELD', account.id + '/' + name)
    return {
        path: '/' + account.id + '/' + name,
        value: String(data.beginParse().skip(offset).loadUintBig(width))
    }
}
export function holds(state: Record<string, string>, condition: Condition) {
    const value = BigInt(state[condition.path]),
        limit = BigInt(condition.value)
    return condition.op === 'eq' ? value === limit : condition.op === 'gte' ? value >= limit : value <= limit
}
export function single(
    account: Account,
    before: Cell,
    envelope: Cell,
    clock: number,
    config?: Cell
): LoadedCase {
    const { address, balance, code, data } = active(before)
    const { src, dest, value, bounce, bounced } = header(envelope)
    const body = loadMessage(envelope.beginParse()).body
    checkReferences([body])
    const embedded = (file: string, root: Cell) => ({
        file,
        sha256: sha(root.toBoc()),
        hash: root.hash().toString('hex')
    })
    return {
        spec: {
            id: account.id,
            clock,
            account: {
                type: 'active',
                network: 'local',
                address,
                balance,
                code: embedded('code', code),
                data: embedded('data', data),
                origin: { source: 'embedded shard account', capturedAt: new Date(clock * 1000).toISOString() }
            },
            messages: [
                {
                    sender: src,
                    destination: dest,
                    value,
                    bounce,
                    body: embedded('body', body),
                    envelope: embedded('message', envelope)
                }
            ]
        },
        phases: true,
        delivery: { before, bounced },
        history: config ? { shardAccount: before, config } : undefined,
        code,
        data,
        bodies: [body],
        envelopes: [envelope]
    }
}

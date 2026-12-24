import {
    Address,
    beginCell,
    Cell,
    CellType,
    loadMessage,
    loadShardAccount,
    storeShardAccount
} from '@ton/core'
import type { LoadedCase } from './snapshot-types.ts'
import { ToolError } from './types.ts'

export function checkHistory(c: LoadedCase) {
    for (const [i, envelope] of (c.envelopes ?? []).entries()) {
        if (!envelope) continue
        const msg = c.spec.messages[i]
        try {
            const { info, body, init } = loadMessage(envelope.beginParse())
            if (
                info.type === 'internal' &&
                !init &&
                info.ihrDisabled &&
                !info.bounced &&
                info.bounce === msg.bounce &&
                info.src.equals(Address.parse(msg.sender)) &&
                info.dest.equals(Address.parse(msg.destination)) &&
                !info.value.other &&
                info.value.coins === BigInt(msg.value) &&
                body.equals(c.bodies[i])
            )
                continue
        } catch {
            // Name the same input for malformed and inconsistent envelopes
        }
        throw new ToolError(5, 'SNAPSHOT_MESSAGE', c.spec.id + ' messages/' + i + '/envelope')
    }
    if (!c.history) return
    const input = c.spec.account
    const { shardAccount } = c.history
    const invalid = (field: string): never => {
        throw new ToolError(5, 'SNAPSHOT_ACCOUNT', c.spec.id + ' ' + field)
    }
    try {
        const block = c.spec.history!.block
        const shardId = BigInt('0x' + block.shard)
        const marker = shardId & -shardId
        const prefix = Address.parse(input.address).hash.readBigUInt64BE()
        if (
            block.workchain === -1
                ? shardId !== 1n << 63n
                : !marker || marker < 8n || ((shardId ^ prefix) & -(marker << 1n)) !== 0n
        )
            invalid('history.block.shard')
        const slice = shardAccount.beginParse()
        const shard = loadShardAccount(slice)
        slice.endParse()
        const a = shard.account
        if (!a || !a.addr.equals(Address.parse(input.address))) return invalid('address')
        if (a.storage.balance.other || a.storage.balance.coins !== BigInt(input.balance)) invalid('balance')
        const state = a.storage.state
        if (state.type !== 'active') return invalid('active state')
        if (!state.state.code?.equals(c.code)) invalid('code')
        if (!state.state.data?.equals(c.data)) invalid('data')
        if (state.state.libraries?.size) invalid('account libraries')
        if (!beginCell().store(storeShardAccount(shard)).endCell().equals(shardAccount))
            invalid('shardAccount')
    } catch (e) {
        if (e instanceof ToolError) throw e
        invalid('shardAccount')
    }
}

// A library reference stores its target hash after the eight-bit exotic tag
export function checkReferences(c: LoadedCase) {
    const known = new Set(c.spec.libraries?.map((b) => b.hash))
    const pending = [c.code, c.data, ...c.bodies, ...(c.libraries ?? [])]
    const seen = new Set<Cell>()
    while (pending.length) {
        const cell = pending.pop()!
        if (seen.has(cell)) continue
        seen.add(cell)
        if (cell.type === CellType.Library) {
            const hash = cell.beginParse(true).skip(8).loadBuffer(32).toString('hex')
            if (!known.has(hash)) throw new ToolError(5, 'SNAPSHOT_LIBRARY_UNDECLARED', hash)
        }
        pending.push(...cell.refs)
    }
}

export function checkClock(c: LoadedCase, clock: number) {
    const shard = c.delivery?.before ?? c.history?.shardAccount
    if (!shard) return
    const paid = loadShardAccount(shard.beginParse()).account!.storageStats.lastPaid
    if (paid > clock)
        throw new ToolError(5, 'SNAPSHOT_ACCOUNT', c.spec.id + ' lastPaid exceeds clock', {
            expected: clock,
            actual: paid
        })
}

export function shardMetadata(c: LoadedCase, shard: Cell, clock: number) {
    const previous = loadShardAccount(shard.beginParse())
    const account = previous.account!
    return {
        source: c.delivery ? 'embedded' : c.history ? 'history' : 'synthetic',
        block: c.spec.history?.block,
        configInputSha256: c.spec.history?.config.sha256,
        inbound: c.spec.messages.map((m) => m.envelope?.hash ?? 'synthetic'),
        supplied: [
            ...(c.history
                ? []
                : c.delivery
                  ? ['config']
                  : ['lastPaid', 'lastLt', 'lastHash', 'storageLt', 'usedBits', 'usedCells', 'config']),
            ...c.spec.messages.flatMap((m, i) => (m.envelope ? [] : ['messages/' + i + '/header']))
        ],
        initialShard: shard.hash().toString('hex'),
        clock,
        lastPaid: String(account.storageStats.lastPaid),
        lastLt: String(previous.lastTransactionLt),
        lastHash: previous.lastTransactionHash.toString(16).padStart(64, '0'),
        storageLt: String(account.storage.lastTransLt),
        usedBits: String(account.storageStats.used.bits),
        usedCells: String(account.storageStats.used.cells),
        libraries: c.spec.libraries ?? []
    }
}

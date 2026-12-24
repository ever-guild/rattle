import { loadShardAccount, type Cell, type Transaction } from '@ton/core'
import type { BoundarySend } from './snapshot-types.ts'
import { basechainTariffs, storageFee, gasFee } from './snapshot-tariffs.ts'
import { forwardFee, outgoingCells, relativeMessageHash } from './snapshot-forward.ts'

type Difference = { phase: string; expected: string; observed: string; remaining: string }
export type FeeReport = {
    status: 'matched' | 'mismatch' | 'incomplete'
    unit: 'nanograms'
    observed: Record<string, string | null>
    calculated?: Record<string, string>
    messages: {
        index: number
        hash: string
        relativeHash: string
        mode: number | null
        paidBy: string
        actual: string
        remaining: string
        calculated?: Record<string, string>
    }[]
    difference?: Difference
    missing?: string
}
function decimal(object: Record<string, bigint>) {
    return Object.fromEntries(Object.entries(object).map(([field, value]) => [field, String(value)]))
}

export function feeReport(
    tx: Transaction,
    cell: Cell,
    before: Cell,
    after: Cell,
    sends: BoundarySend[],
    config?: Cell
): FeeReport {
    const d = tx.description,
        input = tx.inMessage?.info
    const a = loadShardAccount(before.beginParse()).account,
        b = loadShardAccount(after.beginParse()).account
    if (d.type !== 'generic' || input?.type !== 'internal' || !a || !b)
        throw new RangeError('Expected an internal transaction')
    const start = a.storage.balance.coins,
        end = b.storage.balance.coins,
        inbound = input.value.coins
    const cp = d.computePhase,
        ap = d.actionPhase,
        bp = d.bouncePhase
    const storage = d.storagePhase?.storageFeesCollected
    const compute = cp.type === 'vm' ? cp.gasFees : 0n
    const bounce = bp?.type === 'ok' ? bp.messageFees : 0n
    const action = ap?.totalActionFees ?? 0n
    const total = tx.totalFees.coins
    const roots = outgoingCells(cell)
    let sent = 0n,
        remaining = 0n
    const messages: FeeReport['messages'] = []
    for (let i = 0; i < tx.outMessagesCount; i++) {
        const message = tx.outMessages.get(i)?.info,
            root = roots.get(i)
        if (!root || message?.type !== 'internal') throw new RangeError('Missing internal send')
        sent += message.value.coins
        remaining += message.forwardFee
        const mode = sends[i]?.mode ?? null
        messages.push({
            index: i,
            hash: root.hash().toString('hex'),
            relativeHash: relativeMessageHash(root, tx.lt),
            mode,
            paidBy: message.bounced ? 'bounce' : mode === 1 ? 'account' : 'message',
            actual: String(message.value.coins),
            remaining: String(message.forwardFee)
        })
    }
    const report: FeeReport = {
        unit: 'nanograms',
        status: 'incomplete',
        messages,
        observed: {
            ...decimal({
                start,
                inbound,
                sent,
                compute,
                action,
                bounce,
                forwarding: ap?.totalFwdFees ?? 0n,
                remaining,
                total,
                end,
                residual: start + inbound - sent - total - remaining - end
            }),
            storage: storage === undefined ? null : String(storage)
        }
    }
    const incomplete = (reason: string) => {
        report.missing = reason
        return report
    }
    if (!config) return incomplete('Original storage usage and block configuration')
    if (storage === undefined) return incomplete('Storage phase')
    if (a.storageStats.duePayment || d.creditPhase?.dueFeesColelcted || d.storagePhase?.storageFeesDue)
        return incomplete('Storage debt collection')
    if (ap && !ap.success && (action || ap.totalFwdFees)) return incomplete('Action fines')
    if (tx.totalFees.other || input.value.other || input.ihrFee || !input.ihrDisabled)
        return incomplete('Extra currencies or IHR')
    let tariff: ReturnType<typeof basechainTariffs>
    try {
        tariff = basechainTariffs(config)
    } catch (e) {
        return incomplete(String(e))
    }
    const check = (phase: string, expected: bigint, observed: bigint) => {
        if (expected !== observed)
            report.difference ??= {
                phase,
                expected: String(expected),
                observed: String(observed),
                remaining: String(expected - observed)
            }
    }
    const rent = storageFee(before, tx.now, tariff.storage)
    const gas = cp.type === 'vm' ? gasFee(cp.gasUsed, tariff.gas) : 0n
    check('storage', rent, storage)
    check('compute', gas, compute)
    let first = 0n,
        forwarded = 0n,
        rest = 0n,
        refund = 0n
    for (const row of messages) {
        const index = row.index
        const m = tx.outMessages.get(index)!.info
        if (m.type !== 'internal' || !m.ihrDisabled || m.ihrFee || m.dest.workChain !== 0 || m.value.other)
            return incomplete('Basechain internal messages without IHR')
        const fee = forwardFee(roots.get(index)!, tariff.forward)
        row.calculated = decimal(fee)
        rest += fee.remaining
        if (m.bounced) {
            refund += fee.collected
            if (bp?.type !== 'ok') return incomplete('Bounce phase')
            check('bounce', fee.remaining, bp.forwardFees)
        } else {
            first += fee.collected
            forwarded += fee.total
            const send = sends[index]
            if (!send) return incomplete('Corresponding send action')
            if (send.mode === 0 || send.mode === 1)
                check(
                    'send/' + index,
                    BigInt(send.nominal) - (send.mode === 0 ? fee.total : 0n),
                    m.value.coins
                )
        }
        check('forwarding/' + index, fee.remaining, m.forwardFee)
    }
    check('action', first, action)
    check('forwarding', forwarded, ap?.totalFwdFees ?? 0n)
    check('bounce', refund, bounce)
    // The transaction already includes the first part of each forwarding fee
    const charged = rent + gas + first + refund
    const expected = start + inbound - sent - charged - rest
    check('total', charged, total)
    check('balance', expected, end)
    report.calculated = decimal({
        storage: rent,
        compute: gas,
        action: first,
        bounce: refund,
        forwarding: forwarded,
        remaining: rest,
        total: charged,
        end: expected,
        residual: expected - end
    })
    report.status = report.difference ? 'mismatch' : 'matched'
    return report
}

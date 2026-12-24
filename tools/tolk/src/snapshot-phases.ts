import { Cell, type Address, type Transaction, loadOutList } from '@ton/core'
import type { PhaseResult, RawStep } from './snapshot-types.ts'
import { ToolError } from './types.ts'

const hash = (cell: Cell) => cell.hash().toString('hex')
function invalid(message: string): never {
    throw new ToolError(5, 'SNAPSHOT_EVIDENCE', message)
}

// On action failure the poststate no longer contains the compute result
// Acton's full log can recover direct writes to c4 up to the last commit
function rolledBackData(log: string | undefined, count: number, exit: number, initial: Cell, list: Cell) {
    if (!log) invalid('Missing VM log for rolled back c4')
    const lines = log.split('\n')
    let value = hash(initial),
        committed: string | undefined,
        steps = 0
    for (const [i, line] of lines.entries()) {
        if (!line.startsWith('execute ')) continue
        steps++
        const instruction = line.slice(8)
        if (instruction === 'COMMIT') committed = value
        if (instruction === 'POP c4') {
            const stack = lines[i - 2] ?? ''
            const top = /(?:^|\s)(?:~\d+:)?C\{([a-f\d]{64})\}\s*\]$/i.exec(stack)
            if (!/^code cell hash: /i.test(lines[i - 1]) || !/^(?:rel )?stack: /.test(stack) || !top)
                invalid('Missing c4 operand')
            value = top[1].toLowerCase()
        } else if (
            (/\bc4\b/.test(instruction) && instruction !== 'PUSH c4') ||
            /^(?:RUNVM|POPCTR|SETCONTCTR|SETRETCTR|SETALTCTR|SAVECTR)/.test(instruction)
        ) {
            invalid('Unsupported c4 update in VM log')
        }
    }
    const final = /^final c5: C\{([a-f\d]+)\}$/im.exec(log)
    if (steps !== count || !final || !Cell.fromBoc(Buffer.from(final[1], 'hex'))[0]?.equals(list))
        invalid('Incomplete VM steps or final c5')
    if (exit === 0 || exit === 1) return value
    return committed ?? invalid('Missing COMMIT before exception')
}

export function phaseResult(tx: Transaction, raw: RawStep, account: Address, pre: Cell, post: Cell) {
    const d = tx.description
    if (d.type !== 'generic' || d.destroyed)
        throw new ToolError(2, 'UNSUPPORTED', 'Transaction type or destruction')
    const cp = d.computePhase,
        action = d.actionPhase,
        bounce = d.bouncePhase
    if (!cp) invalid('computePhase')
    const committed = cp.type === 'vm' && cp.success
    if (committed !== !!action) invalid('actionPhase')
    if (d.aborted !== !action?.success || (d.aborted && !pre.equals(post))) invalid('aborted or final data')
    if (action?.success && (!action.valid || action.resultCode !== 0)) invalid('action result')
    if (!committed && raw.actions !== null) invalid('Unexpected c5')
    const result: PhaseResult = {
        compute: committed ? 'committed' : cp.type === 'vm' ? 'failed' : 'skipped',
        skipReason: cp.type === 'skipped' ? cp.reason : undefined,
        action: action?.resultCode ?? null,
        actionStatus: !action ? 'skipped' : action.success ? 'applied' : 'failed',
        aborted: d.aborted,
        bounce: bounce?.type ?? 'none',
        c4: null,
        c5: null,
        finalData: hash(post)
    }
    let proposals: { type: string; mode?: number }[] = []
    if (action && cp.type === 'vm') {
        if (!raw.actions) invalid('Missing action list')
        const list = Cell.fromBase64(raw.actions)
        result.c5 = hash(list)
        if (BigInt('0x' + result.c5) !== action.actionListHash) invalid('actionListHash')
        const actions = loadOutList(list.beginParse())
        if (actions.length !== action.totalActions) invalid('action count')
        proposals = actions.map((a) => ({ type: a.type, mode: 'mode' in a ? a.mode : undefined }))
        result.c4 = action.success
            ? hash(post)
            : rolledBackData(raw.vmLog, cp.vmSteps, cp.exitCode, pre, list)
    }
    if (tx.outMessages.size !== tx.outMessagesCount) invalid('outMessages')
    const inbound = tx.inMessage?.info
    if (inbound?.type !== 'internal') invalid('inMessage')
    if (bounce && (!d.aborted || !inbound.bounce)) invalid('Unexpected bounce phase')
    if (!committed && inbound.bounce && !bounce) invalid('Missing bounce phase')
    if (d.aborted) {
        if (tx.outMessagesCount !== (bounce?.type === 'ok' ? 1 : 0)) invalid('Aborted transaction sends')
        if (bounce?.type === 'ok') {
            const message = tx.outMessages.get(0),
                info = message?.info
            if (
                !message ||
                info?.type !== 'internal' ||
                !info.src.equals(account) ||
                !info.dest.equals(inbound.src) ||
                !info.bounced ||
                info.bounce ||
                info.value.other ||
                info.forwardFee !== bounce.forwardFees
            )
                invalid('Bounce message')
            result.bounceMessage = {
                destination: info.dest.toRawString(),
                actual: String(info.value.coins),
                body: hash(message.body)
            }
        }
    }
    return { phases: result, proposals }
}

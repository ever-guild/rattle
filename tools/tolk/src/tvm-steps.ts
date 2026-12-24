import type { Cell } from '@ton/core'
import type { Instruction } from './tvm-mapping.ts'
import { sha } from './proof.ts'

type Cursor = { register: 'c4'; refPath: number[]; bitOffset: number; refOffset: number; bitWidth?: number }
export type Operand = { type: string; value: string; origin: Cursor | 'unknown' }
type Frame = {
    stack: Operand[]
    codeCellHash: string
    bitOffset: number
    opcode: string
    gasRemaining: string
}
export type Step = {
    transaction: string
    executionIndex: number
    codeVersion: string
    codeCellHash: string
    bitOffset: number
    instructionLength: number
    opcode: string
    instructionId?: string
    gasRemaining: string
    stack: Operand[]
    operands: Operand[]
    continuationPath: string[]
    registerWrites: { register: string; value: Operand | 'unknown' }[]
    loaded?: { slot: number; value: Operand }
    branch?: 'taken' | 'not-taken'
}

function operand(raw: string): Operand {
    const cell = /^(C|CS|BC|Cont)\{([0-9A-Fa-f]+)\}$/.exec(raw)
    if (cell) {
        const type = (
            { C: 'cell', CS: 'slice', BC: 'builder', Cont: 'continuation' } as Record<string, string>
        )[cell[1]]
        return {
            type,
            value:
                type === 'continuation'
                    ? 'sha256:' + sha(Buffer.from(cell[2], 'hex'))
                    : cell[2].toLowerCase(),
            origin: 'unknown'
        }
    }
    const type = /^-?\d+$/.test(raw)
        ? 'integer'
        : raw === '(null)' || raw === 'null'
          ? 'null'
          : raw === 'NaN'
            ? 'nan'
            : 'unknown'
    return { type, value: raw, origin: 'unknown' }
}

// Read each edit against the preceding bottom-first stack, including the index of a changed slot
function editStack(previous: Operand[], tokens: string[]) {
    let cursor = 0
    const next: Operand[] = []
    for (const token of tokens) {
        const count = /^([=-])(\d+)$/.exec(token)
        if (count) {
            const end = cursor + Number(count[2])
            if (end > previous.length) return
            if (count[1] === '=') next.push(...previous.slice(cursor, end))
            cursor = end
            continue
        }
        const changed = /^~(\d+):(.+)$/.exec(token)
        if (changed) {
            if (Number(changed[1]) !== cursor || cursor >= previous.length) return
            next.push(operand(changed[2]))
            cursor++
        } else if (token.startsWith('+') && cursor === previous.length) next.push(operand(token.slice(1)))
        else return
    }
    if (cursor === previous.length) return next
}

export function readFrames(log: string, limit: number) {
    const frames: Frame[] = []
    let stack: Operand[] | undefined
    let at: { codeCellHash: string; bitOffset: number } | undefined
    let current: Omit<Frame, 'gasRemaining'> | undefined
    let prefix = false,
        suffix = false
    for (const line of log.split('\n')) {
        const edit = /^(rel )?stack: \[\s*(.*?)\s*\]\s*$/.exec(line)
        if (edit) {
            if (current) {
                suffix = true
                break
            }
            const tokens = edit[2] ? edit[2].split(/\s+/) : []
            if (edit[1] && !stack) {
                prefix = true
                break
            }
            stack = edit[1] ? editStack(stack!, tokens) : tokens.map(operand)
            if (!stack) {
                suffix = true
                break
            }
            continue
        }
        const location = /^code cell hash: ([0-9A-Fa-f]{64}) offset: (\d+)$/.exec(line)
        if (location) {
            at = { codeCellHash: location[1].toLowerCase(), bitOffset: Number(location[2]) }
            continue
        }
        if (line.startsWith('execute ')) {
            if (frames.length >= limit || current) {
                suffix = true
                break
            }
            if (!stack || !at) {
                if (frames.length) suffix = true
                else prefix = true
                break
            }
            current = { stack, ...at, opcode: line.slice(8) }
            at = undefined
            continue
        }
        const gas = /^gas remaining: (-?\d+)$/.exec(line)
        if (gas && current) {
            frames.push({ ...current, gasRemaining: gas[1] })
            current = undefined
        }
    }
    if (current) suffix = true
    return { frames, prefix, suffix }
}

function inputs(frame: Frame) {
    const [op, n] = frame.opcode.split(' ')
    const top = frame.stack.slice(-1)
    if (/^(GTINT|LESSINT|EQINT|NEQINT|ADDINT)$/.test(op)) return [...top, operand(n)]
    if (/^(THROWIF|THROWIFNOT|CTOS|POP|PLDREFIDX|LDREF|LDU|PLDU|LDI|PLDI)$/.test(op)) return top
    if (/^(ADD|SUBR?|MUL|EQUAL|LESS|GREATER|SDEQ|SENDRAWMSG)$/.test(op)) return frame.stack.slice(-2)
    if (op === 'IFELSE') return frame.stack.slice(-3)
    return []
}

// Preserve an origin only across supported loads whose result agrees with the original storage
function loaded(frame: Frame, next: Frame | undefined, root?: Cell) {
    if (!next || !root) return
    const input = frame.stack.at(-1)
    const source = input?.origin
    const [op, n] = frame.opcode.split(' ')
    const set = (fromTop: number, origin: Cursor, type: string, value?: string) => {
        const slot = next.stack.length - fromTop
        const result = next.stack[slot]
        if (!result || result.type !== type || (value !== undefined && result.value !== value)) return
        const observed = (next.stack[slot] = { ...result, origin })
        return { slot, value: observed }
    }
    if (frame.opcode === 'PUSH c4')
        return set(
            1,
            { register: 'c4', refPath: [], bitOffset: 0, refOffset: 0 },
            'cell',
            root.hash().toString('hex')
        )
    if (!source || source === 'unknown' || source.bitWidth !== undefined) return
    let cell = root
    for (const i of source.refPath) cell = cell.refs[i]
    if (op === 'CTOS') return set(1, source, 'slice', cell.hash().toString('hex'))
    if (input.type !== 'slice') return
    if (op === 'PLDREFIDX' || op === 'LDREF') {
        const index = source.refOffset + (op === 'PLDREFIDX' ? Number(n) : 0)
        const child = cell.refs[index]
        if (!child) return
        if (op === 'LDREF') set(1, { ...source, refOffset: index + 1 }, 'slice')
        return set(
            op === 'LDREF' ? 2 : 1,
            { register: 'c4', refPath: [...source.refPath, index], bitOffset: 0, refOffset: 0 },
            'cell',
            child.hash().toString('hex')
        )
    }
    if (!/^(P?LD[IU])$/.test(op)) return
    const width = Number(n),
        offset = source.bitOffset
    if (width < 1 || !Number.isInteger(width) || width + offset > cell.bits.length || cell.isExotic) return
    const slice = cell.beginParse().skip(offset)
    const value = op.endsWith('U') ? slice.loadUintBig(width) : slice.loadIntBig(width)
    const preload = op.startsWith('P')
    if (!preload) set(1, { ...source, bitOffset: offset + width }, 'slice')
    return set(preload ? 1 : 2, { ...source, bitWidth: width }, 'integer', String(value))
}

export type Trace = {
    steps: Step[]
    complete: boolean
    prefixMissing: boolean
    suffixMissing: boolean
    stoppingPoint?: string
}
export function orderedSteps(
    log: string,
    options: {
        transaction: string
        codeVersion: string
        instructions: Instruction[]
        expectedSteps: number
        limit: number
        data: Cell
    }
): Trace {
    const { transaction, codeVersion, expectedSteps } = options
    const { frames, prefix, suffix } = readFrames(log, options.limit)
    const table = new Map(options.instructions.map((i) => [i.id, i]))
    const steps: Step[] = []
    const path: string[] = []
    let storage: Cell | undefined = options.data
    let stoppingPoint: string | undefined
    for (const [executionIndex, frame] of frames.entries()) {
        const { codeCellHash, bitOffset, opcode, gasRemaining, stack } = frame
        const id = codeCellHash + ':' + bitOffset
        const implicit = opcode.startsWith('implicit ')
        const instruction = implicit ? undefined : table.get(id)
        if (!implicit && !instruction) {
            stoppingPoint = 'unmapped location ' + id
            break
        }
        const step: Step = {
            transaction,
            executionIndex,
            codeVersion,
            codeCellHash,
            bitOffset,
            opcode,
            gasRemaining,
            instructionId: instruction?.id,
            instructionLength: instruction?.instructionLength ?? 0,
            stack,
            operands: inputs(frame),
            continuationPath: [...path],
            registerWrites: []
        }
        const value = loaded(frame, frames[executionIndex + 1], storage)
        if (value) step.loaded = value
        if (opcode === 'POP c4' || opcode === 'POP c5') {
            step.registerWrites.push({ register: opcode.slice(-2), value: stack.at(-1) ?? 'unknown' })
            if (opcode === 'POP c4') storage = undefined
        }
        if (opcode === 'SENDRAWMSG' || opcode === 'RAWRESERVE')
            step.registerWrites.push({ register: 'c5', value: 'unknown' })
        const guard = /^THROWIF(NOT)? (\d+)$/.exec(opcode)
        const flag = stack.at(-1)
        if (guard && flag?.type === 'integer')
            step.branch = (flag.value === '0') === !!guard[1] ? 'taken' : 'not-taken'
        if (opcode === 'IFELSE' || opcode === 'IF' || opcode === 'IFNOT') {
            const flag = stack.at(opcode === 'IFELSE' ? -3 : -2)
            if (flag?.type === 'integer') {
                const select = (flag.value !== '0') !== (opcode === 'IFNOT')
                step.branch = select ? 'taken' : 'not-taken'
                if (select || opcode === 'IFELSE') path.push(id)
            }
        }
        if (opcode === 'implicit RET') path.pop()
        steps.push(step)
    }
    const prefixMissing = prefix || !frames.length
    const suffixMissing = suffix || (!prefixMissing && steps.length !== expectedSteps)
    return {
        steps,
        complete: !prefixMissing && !suffixMissing && !stoppingPoint,
        prefixMissing,
        suffixMissing,
        stoppingPoint:
            stoppingPoint ?? (prefixMissing ? 'missing prefix' : suffixMissing ? 'missing suffix' : undefined)
    }
}

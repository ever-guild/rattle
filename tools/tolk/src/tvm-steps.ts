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
    gasRemaining: string | null
    exception?: number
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
    gasRemaining: string | null
    exception?: number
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

// A tuple and its edit prefix, such as +[ 1 [ 2 3 ] ], occupy a single slot
function stackTokens(raw: string) {
    const tokens: string[] = []
    let depth = 0
    let start = 0
    for (const { 0: part, index } of raw.matchAll(/\[|\]|\s+/g)) {
        if (part === '[') depth++
        else if (part === ']') {
            if (!depth) return
            depth--
        } else if (!depth) {
            if (index > start) tokens.push(raw.slice(start, index))
            start = index + part.length
        }
    }
    if (depth) return
    if (start < raw.length) tokens.push(raw.slice(start))
    return tokens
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
    let hasStack = false
    let customThrow = false
    let outOfGas = false
    let exceptionSteps = 0
    let prefix = false,
        suffix = false
    for (const line of log.split('\n')) {
        // Acton may stop before it prints the opcode or its gas record
        if (line.startsWith('unhandled out-of-gas exception:')) {
            outOfGas = true
            suffix = true
            break
        }
        const edit = /^(rel )?stack: \[\s*(.*?)\s*\]\s*$/.exec(line)
        const handler = /^default exception handler, terminating vm with exit code (-?\d+)$/.exec(line)
        // A VM fault transfers to the handler without a gas line. An explicit THROW still logs gas
        if ((edit || handler) && current?.exception !== undefined && !customThrow) {
            if (
                (handler && Number(handler[1]) !== current.exception) ||
                frames.length + exceptionSteps + 2 > limit
            ) {
                suffix = true
                break
            }
            frames.push({ ...current, gasRemaining: null })
            exceptionSteps++
            current = undefined
        }
        if (edit) {
            if (current || hasStack) {
                suffix = true
                break
            }
            if (edit[1] && !stack) {
                prefix = true
                break
            }
            const tokens = stackTokens(edit[2])
            if (!tokens) {
                suffix = true
                break
            }
            hasStack = true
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
            if (frames.length + exceptionSteps >= limit || current) {
                suffix = true
                break
            }
            if (!hasStack || !stack || !at) {
                if (frames.length) suffix = true
                else prefix = true
                break
            }
            current = { stack, ...at, opcode: line.slice(8) }
            at = undefined
            hasStack = false
            continue
        }
        const raised = /^handling exception code (-?\d+): .+$/.exec(line)
        if (raised) {
            if (!current || current.exception !== undefined) {
                suffix = true
                break
            }
            current.exception = Number(raised[1])
            customThrow = line.endsWith(': custom THROW')
            continue
        }
        const gas = /^gas remaining: (-?\d+)$/.exec(line)
        if (gas && current) {
            frames.push({ ...current, gasRemaining: gas[1] })
            current = undefined
        }
    }
    if (current || hasStack || at) suffix = true
    return { frames, exceptionSteps, prefix, suffix, outOfGas }
}

// Position of the condition counted from the top of the TVM stack
export function conditionDepth(op: string) {
    if (/^THROWIF(NOT)?(_SHORT)?$/.test(op) || /^IF(NOT)?RET$/.test(op)) return 1
    if (/^IF(NOT)?(JMP)?$/.test(op)) return 2
    if (op === 'IFELSE') return 3
    return 0
}

function inputs(frame: Frame) {
    const [op, n] = frame.opcode.split(' ')
    const depth = conditionDepth(op)
    if (depth) return frame.stack.slice(-depth)
    const top = frame.stack.slice(-1)
    if (/^(GTINT|LESSINT|EQINT|NEQINT|ADDINT)$/.test(op)) return [...top, operand(n)]
    if (/^(CTOS|POP|PLDREFIDX|LDREF|LDU|PLDU|LDI|PLDI)$/.test(op)) return top
    if (/^(ADD|SUBR?|MUL|EQUAL|LESS|GREATER|SDEQ|SENDRAWMSG)$/.test(op)) return frame.stack.slice(-2)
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
    exceptionSteps: number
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
    const { frames, prefix, suffix, outOfGas } = readFrames(log, options.limit)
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
            exception: frame.exception,
            instructionId: instruction?.id,
            instructionLength: instruction?.instructionLength ?? 0,
            stack,
            operands: inputs(frame),
            continuationPath: [...path],
            registerWrites: []
        }
        const value = frame.exception === undefined && loaded(frame, frames[executionIndex + 1], storage)
        if (value) step.loaded = value
        if (frame.exception === undefined && (opcode === 'POP c4' || opcode === 'POP c5')) {
            step.registerWrites.push({ register: opcode.slice(-2), value: stack.at(-1) ?? 'unknown' })
            if (opcode === 'POP c4') storage = undefined
        }
        if (frame.exception === undefined && (opcode === 'SENDRAWMSG' || opcode === 'RAWRESERVE'))
            step.registerWrites.push({ register: 'c5', value: 'unknown' })
        const op = opcode.split(' ')[0]
        const depth = conditionDepth(op)
        const flag = depth ? stack.at(-depth) : undefined
        if (flag?.type === 'integer') {
            const taken = (flag.value !== '0') !== op.includes('NOT')
            step.branch = taken ? 'taken' : 'not-taken'
            if (op === 'IFELSE' || (taken && (op === 'IF' || op === 'IFNOT'))) path.push(id)
            if (taken && op.endsWith('RET')) path.pop()
        }
        if (opcode === 'implicit RET') path.pop()
        steps.push(step)
    }
    const exceptionSteps = steps.filter((s) => s.gasRemaining === null).length
    const prefixMissing = prefix || (!frames.length && !suffix)
    const suffixMissing = suffix || (!prefixMissing && steps.length + exceptionSteps !== expectedSteps)
    if (outOfGas) stoppingPoint ??= 'out of gas before a complete instruction record'
    return {
        steps,
        exceptionSteps,
        complete: !prefixMissing && !suffixMissing && !stoppingPoint,
        prefixMissing,
        suffixMissing,
        stoppingPoint:
            stoppingPoint ?? (prefixMissing ? 'missing prefix' : suffixMissing ? 'missing suffix' : undefined)
    }
}

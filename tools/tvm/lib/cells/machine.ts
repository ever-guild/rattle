import { Failure, identity } from '../data.ts'
import { decodeBoc, type Cell } from './boc.ts'
import { decode, type Decoded } from './decode.ts'
import { dictionary } from './dictionary.ts'
import type { Candidate, Cursor, Event, Frame, Request, State, Stop, Trace } from './types.ts'

const zero = (): Cell => ({ bits: '', refs: [] })
const cursor = (cell: number): Cursor => ({ cell, bit: 0, ref: 0 })
const integer = (n: number | bigint) => ({ int: String(n) })

// Child IDs already identify structurally interned rows. No digest is used for
// equality or gas. Different input indices can therefore refer to one value.
function intern(cells: Cell[], row: Cell): number {
    const index = cells.findIndex(
        (c) =>
            c.bits === row.bits &&
            c.refs.length === row.refs.length &&
            c.refs.every((r, i) => r === row.refs[i])
    )
    if (index >= 0) return index
    cells.push(row)
    return cells.length - 1
}

export function importCells(rows: Cell[]) {
    const cells = [zero()]
    const ids: number[] = []
    for (let i = rows.length - 1; i >= 0; i--) {
        const { bits, refs } = rows[i]
        ids[i] = intern(cells, { bits, refs: refs.map((r) => ids[r]) })
    }
    return { cells, ids }
}

export function suffix(cells: Cell[], s: Cursor): Cell {
    const full = cells[s.cell]
    return { bits: full.bits.slice(s.bit), refs: full.refs.slice(s.ref) }
}

class Fault {
    code: number
    constructor(code: number) {
        this.code = code
    }
}
class Exhaustion {}
function fault(code: number): never {
    throw new Fault(code)
}
function unsupported(reason: string): never {
    throw new Failure(2, 'UNSUPPORTED_PROFILE', reason)
}

function instruction(trace: Trace, s: State, op: Decoded, next: Cursor, charge: (n: number) => void) {
    const stack = s.stack
    const [arg, ret] = op.args
    const [link] = op.refs
    const need = (n: number) => {
        if (stack.length < n) fault(2)
    }
    const pop = () => stack.pop() ?? fault(2)
    const cell = () => {
        const v = pop()
        return 'cell' in v ? v.cell : fault(7)
    }
    const slice = () => {
        const v = pop()
        return 'slice' in v ? v.slice : fault(7)
    }
    const builder = () => {
        const v = pop()
        return 'builder' in v ? v.builder : fault(7)
    }
    const cont = () => {
        const v = pop()
        return 'cont' in v ? v.cont : fault(7)
    }
    const num = () => {
        const v = pop()
        return 'int' in v ? BigInt(v.int) : fault(7)
    }
    const load = (id: number) => {
        const seen = s.loaded.includes(id)
        if (!seen) s.loaded.push(id)
        charge(seen ? 25 : 100)
    }
    const create = (row: Cell, intermediate = false) => {
        try {
            charge(500)
        } catch (e) {
            // TON charges each new dictionary cell immediately. The pinned
            // Lean handler charges the entire batch after the update.
            if (e instanceof Exhaustion && intermediate)
                unsupported('Gas exhausted between dictionary creations differs between the pinned runners')
            throw e
        }
        return intern(trace.cells, row)
    }
    const store = (b: Cell, tail: Cell) => {
        if (b.bits.length + tail.bits.length > 1023 || b.refs.length + tail.refs.length > 4) fault(8)
        stack.push({ builder: { bits: b.bits + tail.bits, refs: [...b.refs, ...tail.refs] } })
    }
    switch (op.id) {
        case 'PUSHINT_4':
        case 'PUSHINT_8':
            stack.push(integer(arg))
            break
        case 'PUSHNULL':
            stack.push({ null: true })
            break
        case 'DUP':
            need(1)
            stack.push(stack[stack.length - 1])
            break
        case 'SWAP': {
            need(2)
            const right = pop(),
                left = pop()
            stack.push(right, left)
            break
        }
        case 'DROP':
            pop()
            break
        case 'PUSHREF':
            stack.push({ cell: link })
            break
        case 'PUSHREFSLICE':
            load(link)
            stack.push({ slice: cursor(link) })
            break
        case 'PUSHREFCONT':
            load(link)
            stack.push({ cont: cursor(link) })
            break
        case 'CTOS': {
            const id = cell()
            load(id)
            stack.push({ slice: cursor(id) })
            break
        }
        case 'LDREF': {
            const view = slice()
            const id = trace.cells[view.cell].refs[view.ref]
            if (id === undefined) fault(9)
            stack.push({ cell: id }, { slice: { ...view, ref: view.ref + 1 } })
            break
        }
        case 'LDU': {
            const view = slice()
            const bits = trace.cells[view.cell].bits.slice(view.bit, view.bit + arg)
            if (bits.length !== arg) fault(9)
            stack.push(integer(BigInt('0b' + bits)), { slice: { ...view, bit: view.bit + arg } })
            break
        }
        case 'SBITREFS':
        case 'ENDS': {
            const { bits, refs } = suffix(trace.cells, slice())
            if (op.id === 'SBITREFS') stack.push(integer(bits.length), integer(refs.length))
            else if (bits.length || refs.length) fault(9)
            break
        }
        case 'NEWC':
            stack.push({ builder: zero() })
            break
        case 'STU': {
            need(2)
            const b = builder(),
                value = num()
            if (b.bits.length + arg > 1023) fault(8)
            if (value < 0n || value >= 1n << BigInt(arg)) fault(5)
            store(b, { bits: value.toString(2).padStart(arg, '0'), refs: [] })
            break
        }
        case 'STREF':
        case 'STSLICE': {
            need(2)
            const b = builder()
            store(b, op.id === 'STREF' ? { bits: '', refs: [cell()] } : suffix(trace.cells, slice()))
            break
        }
        case 'ENDC':
            stack.push({ cell: create(builder()) })
            break
        case 'PUSHCTR':
            stack.push({ cell: arg === 4 ? s.c4 : s.c5 })
            break
        case 'POPCTR':
            s[arg === 4 ? 'c4' : 'c5'] = cell()
            break
        case 'SAVECTR': {
            if (s.c0 === null) unsupported('SAVECTR needs an ordinary return continuation')
            const reg = arg === 4 ? 'c4' : 'c5'
            const f = trace.frames[s.c0]
            if (f[reg] !== null)
                unsupported('Repeated SAVECTR for ' + reg + ' differs between the pinned runners')
            s.c0 = trace.frames.push({ ...f, [reg]: s[reg] }) - 1
            break
        }
        case 'COMMIT':
            commit(s)
            break
        case 'EXECUTE':
        case 'CALLXARGS_1': {
            const target = cont()
            const n = op.id === 'EXECUTE' ? stack.length : arg
            need(n)
            const saved = stack.splice(0, stack.length - n)
            s.c0 =
                trace.frames.push({
                    code: next,
                    saved,
                    nargs: ret ?? null,
                    c0: s.c0,
                    c2: 'keep',
                    c4: null,
                    c5: null
                }) - 1
            s.cc = { code: target }
            break
        }
        case 'TRY': {
            need(2)
            const handler = cont(),
                target = cont()
            const frame: Frame = {
                code: next,
                saved: [],
                nargs: null,
                c0: s.c0,
                c2: s.c2,
                c4: null,
                c5: null
            }
            s.c0 = trace.frames.push(frame) - 1
            s.c2 = trace.frames.push({ ...frame, code: handler, c0: s.c0 }) - 1
            s.cc = { code: target }
            break
        }
        case 'THROW_SHORT':
            fault(arg)
        case 'implicit-jmpref':
            load(link)
            s.cc = { code: cursor(link) }
            break
        case 'RETALT':
            s.cc = { quit: 1 }
            break
        case 'implicit-ret':
        case 'RET': {
            const c0 = s.c0
            s.c0 = null
            if (c0 === null) s.cc = { quit: 0 }
            else {
                const f = trace.frames[c0]
                const n = f.nargs ?? stack.length
                need(n)
                const join = f.saved.length > 0 || n < stack.length
                s.stack = [...f.saved, ...stack.slice(stack.length - n)]
                if (join) charge(Math.max(0, s.stack.length - 32))
                restore(s, f)
            }
            break
        }
        case 'TUPLE': {
            need(arg)
            const values = stack.splice(stack.length - arg)
            charge(arg)
            stack.push({ tuple: trace.tuples.push(values) - 1 })
            break
        }
        case 'INDEX':
        case 'UNTUPLE': {
            const v = pop()
            if (!('tuple' in v)) fault(7)
            const values = trace.tuples[v.tuple]
            if (op.id === 'INDEX') stack.push(values[arg] ?? fault(5))
            else {
                if (values.length !== arg) fault(7)
                charge(arg)
                stack.push(...values)
            }
            break
        }
        case 'DICTUGETREF':
        case 'DICTUSETREF':
        case 'DICTUMINREF':
        case 'DICTUMAXREF': {
            const put = op.id === 'DICTUSETREF'
            const edge = op.id === 'DICTUMINREF' || op.id === 'DICTUMAXREF'
            need(put ? 4 : edge ? 2 : 3)
            const width = num()
            if (width < 0n || width > (edge ? 256n : 1023n)) fault(5)
            const dict = pop()
            const root = 'null' in dict ? null : 'cell' in dict ? dict.cell : fault(7)
            const key = edge ? 0n : num()
            if (put && (key < 0n || key >= 1n << width)) fault(5)
            const result = dictionary(op.id, Number(width), root, key, put ? cell() : 0, {
                cell: (id) => trace.cells[id],
                load,
                create
            })
            if ('fault' in result) fault(result.fault)
            if ('root' in result) stack.push({ cell: result.root })
            else if (!result.found) stack.push(integer(0))
            else {
                stack.push({ cell: result.value })
                if (edge) stack.push(integer(result.key))
                stack.push(integer(-1))
            }
            break
        }
    }
}

function restore(s: State, f: Frame) {
    s.cc = { code: f.code }
    s.c0 = f.c0
    if (f.c2 !== 'keep') s.c2 = f.c2
    s.c4 = f.c4 ?? s.c4
    s.c5 = f.c5 ?? s.c5
}

function commit(s: State) {
    s.committedState = { c4: s.c4, c5: s.c5 }
    s.commits++
}

export function stop(input: Request, trace: Trace, stage: Stop['stage'], reason: string): Candidate {
    return {
        input,
        trace,
        outcome: {
            schema: 'tvm.cells-stop.v1',
            kind: stage === 'fuel' ? 'cutoff' : 'unsupported',
            stage,
            reason,
            control: trace.states.at(-1)!.cc,
            steps: trace.events.length
        }
    }
}

// Keep one event per fuel step. The fault and c2 transfer happen in the same
// step and a successful quit records its automatic commit in the final state.
export function execute(input: Request): Candidate {
    const { cells, ids } = importCells(decodeBoc(input.codeBocHex))
    const initial: State = {
        cc: { code: cursor(ids[0]) },
        stack: input.stack,
        c0: null,
        c2: null,
        c4: 0,
        c5: 0,
        loaded: [],
        commits: 0,
        committedState: null,
        paid: '0',
        cellCount: cells.length,
        frameCount: 0,
        tupleCount: 0
    }
    const trace: Trace = {
        schema: 'tvm.cells-trace.v1',
        requestSha256: identity(input),
        cells,
        frames: [],
        tuples: [],
        states: [initial],
        events: []
    }
    const limit = BigInt(input.gasLimit)
    for (let index = 0; index < input.fuel; index++) {
        const before = trace.states[index]
        const s: State = { ...before, stack: [...before.stack], loaded: [...before.loaded] }
        let paid = BigInt(s.paid)
        const charge = (n: number) => {
            paid += BigInt(n)
            if (paid > limit) throw new Exhaustion()
        }
        let exception: number | null = null
        let kind: Event['kind'] = 'instruction'
        let op: Decoded | null = null
        try {
            if ('code' in s.cc) {
                const pc = s.cc.code
                op = decode(cells[pc.cell], pc.bit, pc.ref)
                if (op.id === 'implicit-ret' || op.id === 'implicit-jmpref') kind = op.id
                const next = { cell: pc.cell, bit: pc.bit + op.bits.length, ref: pc.ref + op.refs.length }
                s.cc = { code: next }
                charge(op.charge)
                try {
                    instruction(trace, s, op, next, charge)
                } catch (e) {
                    if (!(e instanceof Fault)) throw e
                    exception = e.code
                    kind = 'exception'
                    s.stack = [integer(0), integer(e.code)]
                    charge(50)
                    if (s.c2 === null) s.cc = { excQuit: true }
                    else restore(s, trace.frames[s.c2])
                }
            } else {
                kind = 'halt'
                let exit: number
                if ('quit' in s.cc) exit = s.cc.quit
                else {
                    const value = s.stack.pop()
                    if (!value || !('int' in value)) throw new Error('Unreachable exception continuation')
                    exit = Number(value.int)
                }
                if (exit === 0 || exit === 1) commit(s)
                s.cc = { halted: exit }
            }
        } catch (e) {
            if (e instanceof Exhaustion) {
                s.cc = { halted: -14 }
                s.stack = [integer(paid)]
                kind = 'exhaustion'
            } else if (e instanceof Failure && e.code === 'UNSUPPORTED_PROFILE') {
                cells.length = before.cellCount
                trace.frames.length = before.frameCount
                trace.tuples.length = before.tupleCount
                return stop(input, trace, op ? 'execute' : 'decode', e.message)
            } else throw e
        }
        s.paid = String(paid)
        s.cellCount = cells.length
        s.frameCount = trace.frames.length
        s.tupleCount = trace.tuples.length
        trace.states.push(s)
        trace.events.push({
            index,
            before: index,
            after: index + 1,
            instruction: op,
            kind,
            exception,
            gasBefore: String(limit - BigInt(before.paid)),
            gasAfter: String(limit - paid),
            charge: String(paid - BigInt(before.paid))
        })
        if ('halted' in s.cc) {
            const exitCode = s.cc.halted
            return {
                input,
                trace,
                outcome: {
                    schema: 'tvm.cells-observation.v1',
                    kind: 'halt',
                    vmRaw: -1 - exitCode,
                    exitCode,
                    gasConsumed: s.paid,
                    gasRemaining: String(limit - paid),
                    stack: s.stack,
                    cells,
                    tuples: trace.tuples,
                    liveC4: s.c4,
                    liveC5: s.c5,
                    committed: s.committedState !== null,
                    committedState: s.committedState,
                    commits: s.commits
                }
            }
        }
    }
    return stop(input, trace, 'fuel', 'Fuel exhausted before halt')
}

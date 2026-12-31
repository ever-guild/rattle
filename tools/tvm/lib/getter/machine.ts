import { Failure, identity } from '../data.ts'
import { fits } from '../profile.ts'
import { decode, supported } from './decode.ts'
import { heap, search, type Heap } from './heap.ts'
import {
    type Candidate,
    type Cursor,
    type Event,
    type Item,
    type Request,
    type State,
    type Trace,
    dataBase,
    limit,
    pricing
} from './types.ts'

const integer = (n: bigint | number): Item => {
    supported(fits(BigInt(n)), 'Integer overflow')
    return { int: String(n) }
}

function step(h: Heap, s: State, index: number): [Event, State] {
    const pc = s.pc
    supported(pc !== 'halt', 'Step after halt')
    const instruction = pc === 'quit' ? 'halt' : decode(h.cell(pc.cell), pc)
    const event: Event = { index, instruction, lookup: null, charge: pricing.halt }
    const t: State = { pc, stack: [...s.stack], loaded: [...s.loaded], returns: [...s.returns], paid: s.paid }
    if (pc === 'quit') {
        t.pc = 'halt'
        return [event, t]
    }
    supported(instruction !== 'halt', 'Unexpected halt')
    if (instruction === 'return') {
        t.pc = t.returns.pop() ?? 'quit'
        t.paid += pricing.return
        supported(t.paid <= limit, 'Insufficient getter gas on return')
        event.charge = pricing.return
        return [event, t]
    }
    const { id, arg, span, costBits } = instruction
    const next = { ...pc, bit: pc.bit + span }
    t.pc = next
    t.paid += pricing.base + costBits
    const stack = t.stack
    const pos = (i: number) => {
        supported(i >= 0 && i < stack.length, 'Stack underflow in ' + id)
        return stack.length - 1 - i
    }
    const pop = () => {
        pos(0)
        return stack.pop()!
    }
    const swap = (i: number, j: number) => {
        const x = pos(i),
            y = pos(j)
        ;[stack[x], stack[y]] = [stack[y], stack[x]]
    }
    const num = () => {
        const x = pop()
        supported('int' in x, 'Expected integer in ' + id)
        return BigInt(x.int)
    }
    const slice = () => {
        const x = pop()
        supported('slice' in x, 'Expected slice in ' + id)
        return x.slice
    }
    const cell = () => {
        const x = pop()
        supported('cell' in x, 'Expected cell in ' + id)
        return x.cell
    }
    const cont = () => {
        const x = pop()
        supported('cont' in x, 'Expected continuation in ' + id)
        return x.cont
    }
    const load = (i: number) => {
        const name = h.representatives.get(i)
        supported(name !== undefined, 'Invalid load')
        if (t.loaded.some((x) => h.representatives.get(x) === name)) t.paid += pricing.reload
        else {
            t.paid += pricing.firstLoad
            t.loaded.push(i)
        }
    }
    const call = (target: Cursor) => {
        t.returns.push(next)
        t.pc = target
    }
    const push = (n: bigint | number) => stack.push(integer(n))
    const advance = (v: Cursor) => stack.push({ slice: v })
    const ni = arg & 15,
        nj = arg >> 4
    switch (id) {
        case 'SETCP':
            break
        case 'SWAP':
        case 'XCHG_0I':
            swap(0, ni)
            break
        case 'XCHG_1I':
            swap(1, ni)
            break
        case 'XCHG_IJ':
            swap(nj, ni)
            break
        case 'XCHG3':
            swap(2, 1)
            swap(1, nj)
            swap(0, ni)
            break
        case 'XCHG2':
            swap(1, nj)
            swap(0, ni)
            break
        case 'ROT':
            swap(1, 2)
            swap(0, 1)
            break
        case 'DUP':
            stack.push(stack[pos(0)])
            break
        case 'DROP':
        case 'NIP':
        case 'POP':
            swap(0, ni)
            pop()
            break
        case 'BLKDROP':
            stack.splice(pos(ni - 1), ni)
            break
        case 'BLKDROP2':
            stack.splice(pos(ni + nj - 1), nj)
            break
        case 'PUSHINT_4':
            push(ni)
            break
        case 'PUSHPOW2':
            push(1n << BigInt(arg + 1))
            break
        case 'PUSHINT_LONG':
            push(BigInt.asIntN(span - 13, BigInt('0x' + instruction.hex)))
            break
        case 'MUL':
            push(num() * num())
            break
        case 'GTINT':
            push(num() > BigInt.asIntN(8, BigInt(arg)) ? -1 : 0)
            break
        case 'ABS': {
            const x = num()
            push(x < 0n ? -x : x)
            break
        }
        case 'SGN': {
            const x = num()
            push(x < 0n ? -1 : x === 0n ? 0 : 1)
            break
        }
        case 'MULDIV':
        case 'MULDIVC': {
            const divisor = num(),
                factor = num(),
                x = num()
            supported(divisor > 0n, 'Nonpositive getter divisor')
            const product = x * factor,
                q = product / divisor,
                r = product % divisor
            push(id === 'MULDIV' ? q - (r < 0n ? 1n : 0n) : q + (r > 0n ? 1n : 0n))
            break
        }
        case 'PUSHCTR':
            stack.push({ cell: dataBase })
            break
        case 'CTOS': {
            const i = cell()
            load(i)
            advance(h.start(i))
            break
        }
        case 'LDREF': {
            const [r, rest] = h.link(slice())
            stack.push({ cell: r })
            advance(rest)
            break
        }
        case 'ENDS': {
            const s = slice()
            supported(s.bit === s.end && s.ref === s.refEnd, 'Expected an empty data slice')
            break
        }
        case 'LDDICT':
        case 'PLDDICT': {
            const [any, s] = h.take(slice(), 1)
            const [r, rest] = any ? h.link(s) : [null, s]
            stack.push(r === null ? { null: true } : { cell: r })
            if (id === 'LDDICT') advance(rest)
            break
        }
        case 'LDGRAMS': {
            const [bytes, s] = h.take(slice(), 4)
            const [value, rest] = h.take(s, 8 * Number(bytes))
            push(value)
            advance(rest)
            break
        }
        case 'LDMSGADDR': {
            const s = slice(),
                [tag] = h.take(s, 11),
                [, rest] = h.take(s, 267)
            supported(tag === 1024n, 'Only standard workchain-zero addresses without anycast')
            advance({ ...s, end: rest.bit, refEnd: s.ref })
            advance(rest)
            break
        }
        case 'LDI':
        case 'LDU':
        case 'PLDI':
        case 'PLDU': {
            const [x, rest] = h.take(slice(), arg + 1)
            push(id.endsWith('I') ? BigInt.asIntN(arg + 1, x) : x)
            if (!id.startsWith('P')) advance(rest)
            break
        }
        case 'DICTPUSHCONST': {
            const [root, rest] = h.link(next)
            t.pc = rest
            stack.push({ cell: root })
            push(arg)
            break
        }
        case 'DICTIGETJMPZ':
        case 'DICTUGET': {
            const width = num(),
                root = cell(),
                key = num()
            const jump = id === 'DICTIGETJMPZ'
            supported(width === (jump ? 19n : 256n), 'Unexpected dictionary width')
            const result = search(h, root, key, jump ? 19 : 256, load)
            event.lookup = result
            if (jump) {
                supported(result.leaf, 'Unbound dispatcher key ' + key)
                t.pc = result.leaf
            } else if (result.leaf) {
                advance(result.leaf)
                push(-1)
            } else push(0)
            break
        }
        case 'NULLSWAPIFNOT': {
            const flag = num()
            if (!flag) stack.push({ null: true })
            push(flag)
            break
        }
        case 'CALLDICT':
            push(arg)
            call(h.start(0))
            break
        case 'PUSHCONT':
        case 'PUSHCONT_SHORT':
            stack.push({ cont: { ...pc, bit: pc.bit + costBits, end: next.bit, refEnd: pc.ref } })
            break
        case 'IFJMP': {
            const target = cont()
            if (num()) t.pc = target
            break
        }
        case 'IFELSE': {
            const no = cont(),
                yes = cont()
            call(num() ? yes : no)
            break
        }
    }
    supported(t.paid <= limit, 'Insufficient getter gas')
    event.charge = t.paid - s.paid
    return [event, t]
}

export function execute(input: Request, h: Heap = heap(input)): Candidate {
    const state: State = {
        pc: h.start(0),
        stack: [...input.args, String(input.methodId)].map((x) => integer(BigInt(x))),
        returns: [],
        loaded: [],
        paid: 0
    }
    const trace: Trace = {
        schema: 'tvm.getter-trace.v1',
        requestSha256: identity(input),
        states: [state],
        events: []
    }
    for (let i = 0; i < input.fuel; i++) {
        const s = trace.states[i]
        try {
            const [event, next] = step(h, s, i)
            if (next.pc === 'halt') {
                const stack = next.stack.map((x) => {
                    supported('int' in x, 'Non-integer result')
                    return x.int
                })
                trace.events.push(event)
                trace.states.push(next)
                return {
                    input,
                    trace,
                    outcome: {
                        schema: 'tvm.getter-observation.v1',
                        kind: 'halt',
                        vmRaw: -1,
                        exitCode: 0,
                        gasConsumed: String(next.paid),
                        gasRemaining: String(limit - next.paid),
                        stack,
                        committed: true,
                        c4: 'data',
                        c5: 'empty'
                    }
                }
            }
            trace.events.push(event)
            trace.states.push(next)
        } catch (e) {
            if (!(e instanceof Failure && e.code === 'UNSUPPORTED_PROFILE')) throw e
            return {
                input,
                trace,
                outcome: {
                    schema: 'tvm.getter-stop.v1',
                    kind: 'unsupported',
                    steps: i,
                    pc: s.pc,
                    reason: e.message
                }
            }
        }
    }
    return {
        input,
        trace,
        outcome: {
            schema: 'tvm.getter-stop.v1',
            kind: 'cutoff',
            steps: input.fuel,
            pc: trace.states.at(-1)!.pc,
            reason: 'Analysis fuel exhausted'
        }
    }
}

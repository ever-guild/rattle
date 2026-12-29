import type { Cell } from './boc.ts'
import type { Decoded } from './decode.ts'
import type { Value } from '../profile.ts'

export const profile = 'cp0-cells-v1'
export type Request = {
    schema: 'tvm.cells-request.v1'
    case: string
    profile: typeof profile
    globalVersion: 19
    environment: 'oracle60-v1'
    codeBocHex: string
    stack: Value[]
    gasLimit: string
    fuel: number
}

export type Cursor = { cell: number; bit: number; ref: number }
export type Item =
    Value | { cell: number } | { slice: Cursor } | { builder: Cell } | { tuple: number } | { cont: Cursor }

// c0 = null means quit(0), c2 = null means excQuit. A call inherits c2.
// TRY saves it in both the success and the exception continuation.
export type Frame = {
    code: Cursor
    saved: Item[]
    nargs: number | null
    c0: number | null
    c2: number | null | 'keep'
    c4: number | null
    c5: number | null
}
export type Control = { code: Cursor } | { quit: 0 | 1 } | { excQuit: true } | { halted: number }
export type Snapshot = { c4: number; c5: number }
export type State = {
    cc: Control
    stack: Item[]
    c0: number | null
    c2: number | null
    c4: number
    c5: number
    loaded: number[]
    commits: number
    committedState: Snapshot | null
    paid: string
    cellCount: number
    frameCount: number
    tupleCount: number
}
export type Event = {
    index: number
    before: number
    after: number
    instruction: Decoded | null
    gasBefore: string
    gasAfter: string
    charge: string
    exception: number | null
    kind: 'instruction' | 'implicit-ret' | 'implicit-jmpref' | 'exception' | 'exhaustion' | 'halt'
}
export type Trace = {
    schema: 'tvm.cells-trace.v1'
    requestSha256: string
    // Immutable tables, each state sees only its prefix
    cells: Cell[]
    frames: Frame[]
    tuples: Item[][]
    states: State[]
    events: Event[]
}
export type Observation = {
    schema: 'tvm.cells-observation.v1'
    kind: 'halt'
    vmRaw: number
    exitCode: number
    gasConsumed: string
    gasRemaining: string
    stack: Item[]
    cells: Cell[]
    tuples: Item[][]
    liveC4: number
    liveC5: number
    committed: boolean
    committedState: Snapshot | null
    commits: number
}
export type Stop = {
    schema: 'tvm.cells-stop.v1'
    kind: 'cutoff' | 'unsupported'
    stage: 'fuel' | 'decode' | 'execute' | 'closure' | 'projection'
    reason: string
    control: Control
    steps: number
}
export type Candidate = { input: Request; trace: Trace; outcome: Observation | Stop }

import type { Decoded } from './decode.ts'

export const profile = 'cp0-getter-v1'
export const environment = 'evaa-getters-v1'
export const limit = 1000000
export const maxFuel = 128
export const dataBase = 512
export const depthLimit = 64
export const pricing = { base: 10, firstLoad: 100, reload: 25, return: 5, halt: 0 } as const
export type Build = 'func' | 'tolk'
export type Account = 'supplier' | 'borrower' | 'master'
export type Request = {
    schema: 'tvm.getter-request.v1'
    case: string
    profile: typeof profile
    build: Build
    account: Account
    globalVersion: 19
    environment: typeof environment
    gasLimit: '1000000'
    fuel: number
    codeBocHex: string
    dataBocHex: string
    address: string
    balance: string
    method: string
    methodId: number
    args: string[]
}

export type Cursor = { cell: number; bit: number; end: number; ref: number; refEnd: number }
export type Item = { int: string } | { null: true } | { cell: number } | { slice: Cursor } | { cont: Cursor }
export type State = {
    pc: Cursor | 'quit' | 'halt'
    stack: Item[]
    // Oldest frame first. The bottom frame returns to quit(0).
    returns: Cursor[]
    loaded: number[]
    paid: number
}
export type Lookup = { root: number; key: string; width: 19 | 256; path: number[]; leaf: Cursor | null }
export type Event = {
    index: number
    instruction: Decoded | 'return' | 'halt'
    lookup: Lookup | null
    charge: number
}
export type Trace = {
    schema: 'tvm.getter-trace.v1'
    requestSha256: string
    states: State[]
    events: Event[]
}
export type Observation = {
    schema: 'tvm.getter-observation.v1'
    kind: 'halt'
    exitCode: 0
    vmRaw: -1
    gasConsumed: string
    gasRemaining: string
    stack: string[]
    committed: true
    // State roots name the original data BoC and the unique empty cell.
    c4: 'data'
    c5: 'empty'
}
export type Stop = {
    schema: 'tvm.getter-stop.v1'
    kind: 'cutoff' | 'unsupported'
    reason: string
    steps: number
    pc: State['pc']
}
export type Candidate = { input: Request; trace: Trace; outcome: Observation | Stop }

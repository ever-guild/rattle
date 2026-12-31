import { getMethodId } from '@ton/core'
import { join } from 'node:path'
import { canonical, model, read, requireEvidence } from '../data.ts'
import { builds } from './corpus.ts'
import { encodings } from './decode.ts'
import {
    dataBase,
    depthLimit,
    pricing,
    environment as environmentId,
    limit,
    maxFuel,
    profile
} from './types.ts'

const gas = String(limit)
const seed = '42'
const now = 1750000000
const version = { globalVersion: 19, codepage: 0 }
const methods = ['get_asset_principal', 'getAccountAssetBalance', 'get_asset_total_principals']

// The files describe the machine selected by the adapters. A different file
// with a new evidence hash must not silently change that machine.
const expectedContract = {
    id: profile,
    environment: environmentId,
    ...version,
    gasLimit: gas,
    maxFuel,
    wire: {
        magic: 'b5ee9c72',
        flags: [1, 2],
        offsetBytes: [1, 2],
        minimalWidths: true,
        root: 0,
        maxCells: dataBase,
        maxDepth: depthLimit,
        maxBits: 1023,
        maxRefs: 4,
        ordinaryLevelZeroOnly: true,
        allReachable: true,
        forwardOnly: true
    },
    builds,
    methods: Object.fromEntries(methods.map((name) => [name, getMethodId(name)])),
    programs: 'fixtures/' + profile + '/programs.json',
    initialStack: 'int257 arguments, then method ID',
    cellIndex: { code: 0, data: dataBase },
    pricing,
    implicit: ['implicit-ret', 'halt'],
    dictionaries: {
        dispatcher: 'signed 19-bit keys, non-negative selectors',
        storage: 'unsigned 256-bit keys, inline leaves'
    },
    libraries: [],
    hostCalls: [],
    instructionForms:
        'Exact hex words, except PUSHCONT and PUSHCONT_SHORT headers with inline code from the selected build',
    instructions: encodings,
    acceptance: 'pending'
}

const expectedEnvironment = {
    id: environmentId,
    ...version,
    now,
    seed,
    mode: 1085,
    stack: 'arguments in declared order, then unsigned method id on top',
    gas: { limit: gas, max: gas, credit: '0', consumed: '0' },
    registers: {
        cc: 'code',
        c0: 'quit(0)',
        c1: 'quit(1)',
        c2: 'excQuit',
        c3: 'code',
        c4: 'data',
        c5: 'empty',
        c7: [
            [
                0x076ef1ea,
                0,
                0,
                now,
                0,
                0,
                seed,
                ['balance', null],
                'address',
                null,
                'code',
                ['0', null],
                0,
                null,
                null,
                0,
                null,
                null
            ]
        ]
    },
    libraries: [],
    hostCalls: [],
    loaded: [],
    debug: false,
    committed: false
}

export const contract = read<typeof expectedContract>(join(model, 'profiles', profile + '.json'))
export const environment = read<typeof expectedEnvironment>(join(model, 'profiles', environmentId + '.json'))

export function validateProfile(selected: unknown, initial: unknown) {
    requireEvidence(
        canonical(selected) === canonical(expectedContract),
        'Different getter profile or instruction set'
    )
    requireEvidence(
        canonical(initial) === canonical(expectedEnvironment),
        'Different getter initial environment'
    )
}

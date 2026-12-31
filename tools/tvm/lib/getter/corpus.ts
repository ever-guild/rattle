import { Address, beginCell, getMethodId } from '@ton/core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonical, hash, model, requireEvidence } from '../data.ts'
import { lock } from '../sources.ts'
import { type ActonCall, readActon, validateBooks } from './acton.ts'
import { type Account, type Request, environment, profile, maxFuel } from './types.ts'

export const fixtures = join(model, 'fixtures', profile)
export const builds = ['func', 'tolk'] as const
const principal = 'get_asset_principal'
const balance = 'getAccountAssetBalance'
const calls: [string, Account, string, string[], string[]][] = [
    ['supplier', 'supplier', principal, ['42'], ['254']],
    ['borrower', 'borrower', principal, ['42'], ['-1']],
    ['missing', 'supplier', principal, ['43'], ['0']],
    ['supply-round', 'supplier', balance, ['42', '1250000000000', '1000000000000'], ['317']],
    ['borrow-round', 'borrower', balance, ['42', '1000000000000', '1500000000000'], ['-2']],
    ['totals', 'master', 'get_asset_total_principals', ['42'], ['254', '1']]
]

export function addressBoc(address: string) {
    return beginCell().storeAddress(Address.parseRaw(address)).endCell().toBoc({ idx: false, crc32: false })
}

export type Example = { input: Request; acton: ActonCall }

export function corpus(dir = fixtures): Example[] {
    return builds.flatMap((build) => {
        const load = (name: string) => {
            const f = build + '-' + name + '.boc'
            const bytes = readFileSync(join(dir, f))
            requireEvidence(
                hash(bytes) === lock.evidence['fixtures/' + profile + '/' + f],
                'Different EVAA artifact ' + f
            )
            return bytes
        }
        const user = load('user'),
            master = load('master')
        const capture = readActon(load('inputs'), user, master)
        validateBooks(capture.accounts)
        return calls.map(([name, account, method, args, expected], i) => {
            const acton = capture.calls[i],
                methodId = getMethodId(method)
            requireEvidence(
                acton.methodId === methodId &&
                    acton.exitCode === 0 &&
                    canonical(acton.stack) === canonical(expected),
                'Different Acton call ' + build + '-' + name
            )
            const input: Request = {
                schema: 'tvm.getter-request.v1',
                case: build + '-' + name,
                build,
                account,
                profile,
                environment,
                globalVersion: 19,
                gasLimit: '1000000',
                fuel: maxFuel,
                codeBocHex: (account === 'master' ? master : user).toString('hex'),
                ...capture.accounts[account],
                method,
                methodId,
                args: [...args]
            }
            return { input, acton }
        })
    })
}

export function images() {
    const calls = corpus().map((x) => x.input)
    function find(name: string) {
        const x = calls.find((item) => item.case === name)
        requireEvidence(x, 'Missing EVAA account ' + name)
        return x
    }
    return {
        funcUser: find('func-supplier').codeBocHex,
        funcMaster: find('func-totals').codeBocHex,
        tolkUser: find('tolk-supplier').codeBocHex,
        tolkMaster: find('tolk-totals').codeBocHex,
        positive: find('func-supplier').dataBocHex,
        negative: find('func-borrower').dataBocHex,
        pool: find('func-totals').dataBocHex
    }
}

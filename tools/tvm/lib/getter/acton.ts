import { Address, beginCell, Cell, Dictionary } from '@ton/core'
import { Failure, requireEvidence } from '../data.ts'

export type GetterAccount = { address: string; balance: string; dataBocHex: string }
export type ActonAccounts = { master: GetterAccount; supplier: GetterAccount; borrower: GetterAccount }
export type ActonCall = { methodId: number; exitCode: number; gasConsumed: string; stack: string[] }
export type ActonRead = { accounts: ActonAccounts; calls: ActonCall[] }

const check: typeof requireEvidence = requireEvidence

function oneRoot(bytes: Buffer): Cell {
    const roots = Cell.fromBoc(bytes)
    check(roots.length === 1, 'Expected one Acton capture root')
    return roots[0]
}

function parseAccount(cell: Cell, code: Cell): GetterAccount {
    const s = cell.beginParse()
    const address = s.loadAddress()
    check(address.workChain === 0, 'Account address must use workchain 0')
    const balance = s.loadCoins()
    check(s.loadRef().equals(code), 'Wrong code mounted on the account')
    const data = s.loadRef()
    check(s.remainingBits === 0 && s.remainingRefs === 0, 'Extra account input data')
    return {
        address: address.toRawString(),
        balance: balance.toString(),
        dataBocHex: data.toBoc({ idx: false, crc32: false }).toString('hex')
    }
}

export function readActon(bytes: Buffer, userCode: Buffer, masterCode: Buffer): ActonRead {
    try {
        const root = oneRoot(bytes)
        const s = root.beginParse()
        check(
            s.remainingBits === 0 && s.remainingRefs === 4,
            'Capture root must contain exactly four refs and no bits'
        )
        const user = oneRoot(userCode)
        const accounts = {
            master: parseAccount(s.loadRef(), oneRoot(masterCode)),
            supplier: parseAccount(s.loadRef(), user),
            borrower: parseAccount(s.loadRef(), user)
        }
        const record = s.loadRef()
        const calls: ActonCall[] = []
        const r = record.beginParse()
        while (r.remainingBits > 0) {
            check(r.remainingBits >= 17 + 32 + 32 + 64, 'Truncated getter record')
            const methodId = r.loadUint(17)
            const exitCode = r.loadInt(32)
            const gasConsumed = r.loadUint(32).toString()
            const stack: string[] = [r.loadInt(64).toString()]
            // Totals returns the second signed value in the final record.
            if (methodId === 71695) stack.push(r.loadInt(64).toString())
            calls.push({ methodId, exitCode, gasConsumed, stack })
        }
        check(r.remainingBits === 0 && r.remainingRefs === 0, 'Extra getter record data')
        check(calls.length === 6, 'Expected six getter records')
        check(
            calls.map((c) => c.methodId).join(',') === '79099,79099,79099,85756,85756,71695',
            'Unexpected getter method order'
        )
        return { accounts, calls }
    } catch (e) {
        if (e instanceof Failure) throw e
        throw new Failure(5, 'INCOMPLETE_EVIDENCE', 'Malformed Acton capture record')
    }
}

// Acton 1.2.1 treasuries after mounting the EVAA fixture from books.tolk.
const fixture = {
    master: {
        address: '0:a1c2bb12cade43ae884c99a10e6d1bbccea08b0b84e48fc14b3388c4c5d93f95',
        balance: '9999999979399'
    },
    supplier: {
        address: '0:9b69cea0a69366ef4ce61526c3b497787b797415c1214a9d4484e56a96f73b97',
        balance: '9999999979399'
    },
    borrower: {
        address: '0:d200e1c8f554630fe7591125988513bcdc533b3d29163d205404ba007618f003',
        balance: '9999999979399'
    }
} as const

function cellHex(cell: Cell) {
    return cell.toBoc({ idx: false, crc32: false }).toString('hex')
}
function empty() {
    return beginCell().endCell()
}
function position(master: Address, owner: Address, principal: number): Cell {
    // Build the standard HashmapE(256, signed int64) independently via TON's dictionary implementation.
    const positions = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.BigInt(64))
    positions.set(42n, BigInt(principal))
    return beginCell()
        .storeCoins(8)
        .storeAddress(master)
        .storeAddress(owner)
        .storeDict(positions)
        .storeInt(0, 64)
        .storeUint(0, 3)
        .endCell()
}

function market(admin: Address, supply: number, borrow: number): Cell {
    const config = beginCell()
        .storeDict(null)
        .storeInt(-1, 8)
        .storeAddress(admin)
        .storeRef(empty())
        .storeDict(null)
        .storeAddress(admin)
        .endCell()
    const assets = Dictionary.empty(Dictionary.Keys.BigUint(256), Dictionary.Values.Buffer(68))
    const rates = Buffer.alloc(68)
    rates.writeBigUInt64BE(1000000000000n, 0)
    rates.writeBigUInt64BE(1000000000000n, 8)
    rates.writeBigInt64BE(BigInt(supply), 16)
    rates.writeBigInt64BE(BigInt(borrow), 24)
    rates.writeUInt32BE(1750000000, 32)
    assets.set(42n, rates)
    return beginCell().storeRef(empty()).storeRef(empty()).storeRef(config).storeDict(assets).endCell()
}

export function validateBooks(accounts: ActonAccounts): void {
    for (const name of ['master', 'supplier', 'borrower'] as const) {
        const actual = accounts[name]
        const expected = fixture[name]
        check(
            actual.address === expected.address && actual.balance === expected.balance,
            `${name} address or balance differs from pinned fixture`
        )
    }
    const masterAddress = Address.parseRaw(fixture.master.address)
    const supplierAddress = Address.parseRaw(fixture.supplier.address)
    const borrowerAddress = Address.parseRaw(fixture.borrower.address)
    const expected = {
        master: market(supplierAddress, 254, 1),
        supplier: position(masterAddress, supplierAddress, 254),
        borrower: position(masterAddress, borrowerAddress, -1)
    }
    for (const name of ['master', 'supplier', 'borrower'] as const) {
        const hex = accounts[name].dataBocHex
        check(hex === cellHex(expected[name]), `${name} data differs from books.tolk fixture layout`)
    }
}

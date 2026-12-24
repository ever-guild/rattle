import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { TestContext } from 'node:test'
import { Address, beginCell, Cell } from '@ton/core'
import { sha } from '../src/proof.ts'
import type { SnapshotCase } from '../src/snapshot-types.ts'

export function branchFixture(t: TestContext) {
    const root = mkdtempSync(join(tmpdir(), 'two guards '))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    cpSync('tests/fixtures/tvm-mapping', root, { recursive: true })
    const entry = 'contracts/Branch.tolk'
    execFileSync('acton', ['compile', entry, '--boc', 'code.boc', '--source-map', 'initial.json'], {
        cwd: root
    })
    const code = Cell.fromBoc(readFileSync(join(root, 'code.boc')))[0]
    const address = new Address(0, Buffer.alloc(32, 2)).toRawString(),
        sender = new Address(0, Buffer.alloc(32, 3)).toRawString()
    function boc(cell: Cell, file: string) {
        const bytes = cell.toBoc()
        writeFileSync(join(root, file), bytes)
        return { file, sha256: sha(bytes), hash: cell.hash().toString('hex') }
    }
    const data = beginCell().storeRef(beginCell().storeUint(42, 32)).endCell()
    const spec: SnapshotCase = {
        id: 'branch',
        account: {
            type: 'active',
            network: 'local',
            address,
            balance: '1000000000',
            code: boc(code, 'code.boc'),
            data: boc(data, 'data.boc'),
            origin: { source: 'local', capturedAt: '2026-12-24T00:00:00Z' }
        },
        messages: [
            [1, 7],
            [2, 7],
            [12, 8],
            [4, 8]
        ].map(([amount, limit], i) => ({
            sender,
            destination: address,
            value: '100000000',
            bounce: false,
            body: boc(beginCell().storeUint(amount, 8).storeUint(limit, 8).endCell(), i + '.boc')
        }))
    }
    const emulator = { acton: '1.2.1', clock: 1750000000, seed: '42' }
    return { root, code, spec, emulator, entry, data }
}

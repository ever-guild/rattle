import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beginCell } from '@ton/core'
import { sha } from '../src/proof.ts'
import { loadLibraries } from '../src/snapshot-input.ts'
import { ToolError } from '../src/types.ts'

test('pinned libraries resolve locally and are revalidated on every load', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'snapshot library '))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const cell = beginCell().storeUint(0x1234, 16).endCell()
    const file = join(root, 'library.boc')
    const bytes = cell.toBoc()
    writeFileSync(file, bytes)
    const pinned = { hash: cell.hash().toString('hex'), file: 'library.boc', sha256: sha(bytes) }
    assert.throws(() => loadLibraries(root, [pinned, pinned]), { code: 'SNAPSHOT_LIBRARY_DUPLICATE' })
    assert.deepEqual(
        loadLibraries(root, [pinned]).map((v) => v.hash().toString('hex')),
        [pinned.hash]
    )
    unlinkSync(file)
    assert.throws(
        () => loadLibraries(root, [pinned]),
        (e) =>
            e instanceof ToolError && e.code === 'SNAPSHOT_LIBRARY_MISSING' && e.message.includes(pinned.hash)
    )
    writeFileSync(file, beginCell().storeUint(0x5678, 16).endCell().toBoc())
    assert.throws(
        () => loadLibraries(root, [pinned]),
        (e) =>
            e instanceof ToolError && e.code === 'SNAPSHOT_LIBRARY_DIGEST' && e.message.includes(pinned.hash)
    )
})

test('library root must match the requested TVM hash', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'snapshot library '))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const cell = beginCell().storeUint(1, 1).endCell()
    const bytes = cell.toBoc()
    writeFileSync(join(root, 'library.boc'), bytes)
    const wrong = beginCell().storeUint(0, 1).endCell().hash().toString('hex')
    assert.throws(
        () => loadLibraries(root, [{ hash: wrong, file: 'library.boc', sha256: sha(bytes) }]),
        (e) => e instanceof ToolError && e.code === 'SNAPSHOT_LIBRARY_CELL' && e.message.includes(wrong)
    )
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { counts, profiles } from './profiles.mjs'

const source = readFileSync(new URL('./claims.json', import.meta.url), 'utf8')

test('Require the named proofs from every release profile', () => {
    const list = profiles(source)
    const expected = Object.values(counts).reduce((total, count) => total + count, 0)
    assert.equal(expected, 412)
    for (const [name, profile] of Object.entries(list)) {
        const nameOfRoot = Object.keys(profile.roots)[0]
        const changed = structuredClone(list)
        delete changed[name].roots[nameOfRoot]
        assert.throws(() => profiles(JSON.stringify(changed)), /Missing proof root/)
        delete changed[name]
        assert.throws(() => profiles(JSON.stringify(changed)), /Different proof profiles/)
    }
})

test('Reject ambiguous names, unknown policies and incomplete proof identities', () => {
    const rule = 'Rattle-rule-crate-theorems.add'
    const list = profiles(source)
    const id = JSON.stringify(rule)
    assert.throws(() => profiles(source.replace(id, id + ': "old", ' + id)), /Rattle-rule/)
    for (const change of [
        r => { delete r.rule.closure },
        r => { r.rule.closure = 'g'.repeat(64) },
        r => { r.rule.roots[rule] = 'a'.repeat(63) },
        r => { r.rule.roots = { ['-' + rule]: list.rule.roots[rule] } },
        r => { r.rule.roots = { 'Reservation.admit': list.rule.roots[rule] } },
        r => { r.program.copies = {} },
        r => { r.program.copies['std.contracts.cache'] = -1 },
        r => { r.rule.background.push('Prim.Axiom.extra') },
        r => { r.tvm.background = [] },
        r => { r.tvm.native.push('char') },
        r => { r['wasm-output'].skip = true }
    ]) {
        const changed = structuredClone(list)
        change(changed)
        assert.throws(() => profiles(JSON.stringify(changed)))
    }
})

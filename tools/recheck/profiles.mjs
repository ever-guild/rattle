import { deepStrictEqual } from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseUnique } from '../tolk/src/json.ts'
import { requireCheck, sha256 } from './read.mjs'

// A missing section must fail before the first check. Review the counts with any change to the proof list.
export const counts = {
    tvm: 157,
    'tvm-cp0': 52,
    'wasm-deposit': 3,
    'wasm-core': 2,
    'wasm-shared': 2,
    'wasm-model': 2,
    'wasm-output': 119,
    contracts: 41,
    'x86-complete': 2,
    'x86-user': 1,
    rule: 1,
    program: 5
}

export function profiles(source) {
    const claims = parseUnique(source)
    const seen = new Set()
    deepStrictEqual(Object.keys(claims).sort(), Object.keys(counts).sort(), 'Different proof profiles')
    for (const [name, profile] of Object.entries(claims)) {
        const { roots, native, background, copies, closure } = profile
        const compiled = name === 'program' || name === 'rule'
        const keys = ['closure', 'native', 'roots']
        if (compiled) keys.push('background')
        if (name === 'program') keys.push('copies')
        deepStrictEqual(Object.keys(profile).sort(), keys.sort(), 'Different fields for ' + name)
        const text = compiled || name === 'contracts' || name === 'wasm-output'
        deepStrictEqual(native, text ? ['nat', 'char', 'string'] : ['nat'], 'Unexpected native extensions for ' + name)
        deepStrictEqual(background, compiled ? ['Prim.Axiom.ac', 'Prim.Axiom.lem'] : undefined,
            'Unexpected library axioms for ' + name)
        requireCheck(typeof closure === 'string' && /^[a-f0-9]{64}$/.test(closure),
            'Invalid checked dependency closure for ' + name)
        if (name === 'program') {
            requireCheck(copies && Object.keys(copies).length > 0, 'Missing repeated modules for ' + name)
            for (const [dir, count] of Object.entries(copies))
                requireCheck(/^[a-z]+\.(contracts|theorem)\.cache$/.test(dir) && Number.isSafeInteger(count) &&
                    count > 0, 'Invalid repeated module count for ' + dir)
        }
        requireCheck(Object.keys(roots).length === counts[name], 'Missing proof root for ' + name)
        for (const [key, hash] of Object.entries(roots)) {
            requireCheck(!seen.has(key), 'Repeated proof root ' + key)
            seen.add(key)
            requireCheck(key && !/^-|\s/.test(key) && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash),
                'Invalid proof identity for ' + name)
        }
    }
    return claims
}

export function proofList(evidence) {
    evidence.stage('proof list')
    const source = readFileSync(join(import.meta.dirname, 'claims.json'), 'utf8')
    const hash = sha256(source)
    if (evidence.data.claims) requireCheck(evidence.data.claims === hash, 'Changed proof list')
    evidence.data.claims = hash
    return profiles(source)
}

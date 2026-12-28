import assert from 'node:assert/strict'
import { list } from '../proofs/deposit.mjs'
import { verifyTerm } from '../proofs/entry.mjs'
import { split } from '../proofs/image.mjs'

// Check the direct call after resolving a slot. AnTT reads the proposed
// index again and keeps the continuation of the original indirect call.
function call(name, slot, target) {
    const encoded = []
    for (let n = target; ; n >>>= 7) {
        encoded.push(n < 128 ? n : (n & 127) | 128)
        if (n < 128) break
    }
    const operand = '(' + encoded.join(' ∷ ') + ' ∷ rest)'
    return `
pub ${name} : Check image site ${slot} ${target}
${name} = (refl, record { entry = refl; wrapper = (refl, refl, refl); expected = refl;
                         selected = refl; worker = (refl, refl, refl) })

abbrev ${name}-path : Path image site ${slot} ${target}
${name}-path = inspect image site ${slot} ${target} ${name}

pub ${name}-call : (arg base size : ℕ) (ram : List ℕ) (sp hp lo tls : ℕ) →
    execution image site ${slot} ${target} ${name}-path arg base size ram sp hp lo tls
${name}-call arg base size ram sp hp lo tls =
    enter image site ${slot} ${target} ${name}-path arg base size ram sp hp lo tls
      ${operand} (decoded ${operand} ${target} rest refl)
`
}

// Both monomorphizations print as std::thread::run. The active element
// segment decides which function gets the job at each slot.
export function checkDispatch(bytes) {
    const { image, names, definitions } = split(bytes)
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes))
    assert.equal(imports.at(-1).kind, 'memory')
    const functions = imports.filter(({ kind }) => kind === 'function').length
    assert.equal(names.length, definitions.length + functions)
    const labels = names.map((name) => name.toString())
    const runs = labels.flatMap((name, i) => (name === 'std::thread::run' ? [i] : []))
    assert.equal(runs.length, 2)
    const [outer, inner] = runs
    const wrapper = definitions[labels.indexOf('rattle_thread') - functions].body
    const invoke = Buffer.from([32, 1, 32, 0, 17, 17, 0])
    const offset = wrapper.indexOf(invoke)
    assert.ok(offset >= 0)
    const rest = wrapper.subarray(offset + invoke.length)

    const proof = `from Prim.Native.Nat use ℕ
from RattleWasm.Binary use more, positive, byte
from RattleWasmOutput.IndexBytes use decoded
from RattleWasmOutput.WorkerEntry use tail
from RattleWasmOutput.WorkerDispatch use Site, Path, Check, inspect, enter, execution, unique, nonzero
from RattleWasmOutput.CounterImage use Image
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev image : Image
image = ${image}

abbrev rest : List ℕ
rest = ${list(rest)}

abbrev ty : List ℕ
ty = 17 ∷ 0 ∷ rest

abbrev site : Site
site = record {
    room = 240; type-index = 17; imm = 240 ∷ 1 ∷ tail ty; ty = ty; rest = rest;
    space = more {high = 1} omega omega omega (positive omega omega (λ _. omega));
    operand = byte omega
  }
${call('outer', 4, outer)}
${call('inner', 5, inner)}
pub distinct : Check image site 4 ${inner} → ⊥
distinct bad = omega (unique image site site 4 ${outer} ${inner} outer bad)

pub null : Check image site 0 ${outer} → ⊥
null = nonzero image site ${outer}
`
    verifyTerm(proof, undefined, { stepLimit: 500_000_000 })
}

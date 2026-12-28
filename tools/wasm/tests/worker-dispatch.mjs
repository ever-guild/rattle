import assert from 'node:assert/strict'
import { list } from '../proofs/deposit.mjs'
import { verifyTerm } from '../proofs/entry.mjs'
import { split } from '../proofs/image.mjs'

function call(name, slot, target) {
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
`
}

// The first entry in this fixture is a destructor. Change only its
// function index. The replacement accepts an i64 and returns an i64.
function wrongResult(bytes, elementsAt, replacement) {
    // One active segment puts six functions in table zero, starting at slot one.
    assert.ok(Number.isInteger(elementsAt))
    const segment = Buffer.from([1, 0, 65, 1, 11, 6])
    const at = elementsAt + segment.length
    assert.deepEqual(bytes.subarray(elementsAt, at), segment)
    assert.ok(bytes[at] < 128 && replacement >= 0 && replacement < 128)
    assert.notEqual(bytes[at], replacement)
    const copy = Buffer.from(bytes)
    copy[at] = replacement
    return copy
}

function traps(bytes, slot) {
    function unexpected() {
        assert.fail('The worker called the host')
    }
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 4096, shared: true })
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
        env: { memory },
        rattle: { abort: unexpected, trap: unexpected, remainder: unexpected, spawn: unexpected },
        sys: { write: unexpected, report: unexpected }
    })
    assert.throws(() => exports.rattle_thread(slot, 12884901892n, 0, 65536), WebAssembly.RuntimeError)
}

// Both monomorphizations print as std::thread::run. The active element
// segment decides which function gets the job at each slot.
export function checkDispatch(bytes) {
    const { image, names, definitions, parts } = split(bytes)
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

    const proof = (image, extra, checks) => `from Prim.Native.Nat use ℕ
from RattleWasm.Binary use more, positive, byte
${extra}from RattleWasmOutput.WorkerEntry use tail
from RattleWasmOutput.WorkerFault use Trap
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

${checks}`
    const limits = { stepLimit: 500_000_000 }
    traps(bytes, 0)
    traps(bytes, 7)
    verifyTerm(proof(image, 'from RattleWasmOutput.WorkerFault use missing\n', `
pub empty : (ram : List ℕ) (heap : ℕ) → Trap image site 4 ${outer} outer-path 0 12884901892 0 65536 ram heap
empty ram heap = missing image site 4 ${outer} outer-path 0 12884901892 0 65536 ram heap refl

pub beyond : (ram : List ℕ) (heap : ℕ) → Trap image site 4 ${outer} outer-path 7 12884901892 0 65536 ram heap
beyond ram heap = missing image site 4 ${outer} outer-path 7 12884901892 0 65536 ram heap refl
`), undefined, limits)

    const replacement = labels.indexOf('rt.map_pages')
    const wrong = wrongResult(bytes, parts.elementsAt, replacement)
    traps(wrong, 1)
    const extra = `from RattleWasm.Numeric use i64
from RattleWasmOutput.WorkerFault use mismatch
from std.Path use ap
`
    verifyTerm(proof(split(wrong).image, extra, `
pub incompatible : (ram : List ℕ) (heap : ℕ) → Trap image site 4 ${outer} outer-path 1 12884901892 0 65536 ram heap
incompatible ram heap = mismatch image site 4 ${outer} outer-path 1 12884901892 0 65536 ram heap
    ${replacement} (record { parameters = [ i64 ]; results = [ i64 ] })
    (refl, (refl, refl, refl))
    (λ same. absurd (cc (ap (λ s. s.results) same)))
`), undefined, limits)
}

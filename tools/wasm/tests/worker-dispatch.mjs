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

// Replay the first recorded job in two model schedules after allocation
// Pool slot zero runs the callback at table index four in both schedules
function handoff(spawn, body, target, job) {
    const [slot, address, base, size] = job
    assert.equal(slot, 4)
    // One size byte followed by a group of two i32 locals
    assert.deepEqual(body.subarray(0, 4), Buffer.from([body.length - 1, 1, 2, 127]))
    // AnTT checks the four local.get instructions, the call and its result branch
    // in the last 27 bytes of the helper
    const setup = body.subarray(4, -27)
    const operand = body.subarray(-18)
    const cleanup = body.subarray(-11)
    const actual = `image site 4 ${target} outer-path ${address} request ${base} ${size}
        sender [] globals shared 5 ${spawn} setup operand cleanup`
    return `
abbrev setup : List ℕ
setup = ${list(setup)}

abbrev operand : List ℕ
operand = ${list(operand)}

abbrev cleanup : List ℕ
cleanup = ${list(cleanup)}

abbrev sender : Frame
sender = frame 1 [ 11 ] [ 99 ] [] []

mod _ (request : ℕ) (globals previous : List ℕ) (shared : Shared) where
  abbrev old : Store
  old = record { globals = [ 1, 23, 3, 4 ]; memory = previous }

  abbrev regs : Registers old.globals
  regs = record { stack = 1; heap = 23; limit = 3; tls = 4; layout = refl }

  abbrev accepted : WorkerPost.Check ${actual}
  accepted = record { function = (refl, refl, refl); instruction = byte omega; binding = refl;
      fits = (omega, (omega, (omega, (omega, tt)))) }

  abbrev expected : ℕ → WorkerSystem
  expected heap =
      let code = implementation outer-path.image ${target} in
      let wrapper = frame 0 rest [] [ 4, ${address}, ${base}, ${size} ] [] in
      let worker = active (frame 0 code.code [] (${address} ∷ zeros code.locals) []) [ wrapper ]
            (record { globals = [ ${base + size}, heap, ${base + 240}, ${base} ]; memory = shared.memory }) in
      let parent = active (frame 1 [ 11 ] [ 1, 99 ] [] []) []
            (record { globals = globals; memory = shared.memory }) in
      project [ parent ] [] shared worker

  pub first-job : WorkerPath outer-path.image.guest outer-path.image.imports
      (resting (WorkerPost.before ${actual} [])) (resting (expected outer-path.image.initial.heap))
  first-job =
      let ok = WorkerPost.inspect ${actual} accepted in
      (WorkerPost.fresh ${actual} ok).path

  pub next-job : WorkerPath outer-path.image.guest outer-path.image.imports
      (resting (WorkerPost.before ${actual} [ finished [] old ])) (resting (expected 23))
  next-job =
      let ok = WorkerPost.inspect ${actual} accepted in
      (WorkerPost.reuse ${actual} ok old regs).path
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
export function checkDispatch(bytes, job) {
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
    const spawn = labels.indexOf('rt.spawn')
    assert.ok(spawn >= functions)
    const helper = definitions[spawn - functions].body
    const post = handoff(spawn, helper, outer, job)
    const schedule = `from RattleWasm.Execution use zeros
from RattleWasm.Machine use Store, Frame, frame, active, finished
from RattleWasmOutput.WorkerTurn use Shared
from RattleWasmOutput.WorkerFault use missing
from RattleWasmOutput.WorkerDispatch use implementation
from RattleWasmOutput.ConcurrencySimulation use WorkerSystem, WorkerPath, project, resting
from RattleWasmOutput.Sections use Registers
use RattleWasmOutput.WorkerPost
`
    verifyTerm(proof(image, schedule, `${post}
pub empty : (ram : List ℕ) (heap : ℕ) → Trap image site 4 ${outer} outer-path 0 12884901892 0 65536 ram heap
empty ram heap = missing image site 4 ${outer} outer-path 0 12884901892 0 65536 ram heap refl

pub beyond : (ram : List ℕ) (heap : ℕ) → Trap image site 4 ${outer} outer-path 7 12884901892 0 65536 ram heap
beyond ram heap = missing image site 4 ${outer} outer-path 7 12884901892 0 65536 ram heap refl
`), undefined, limits)

    // Both operands are i32, so the engine accepts the size in place of the base
    const at = bytes.indexOf(helper)
    assert.ok(at >= 0)
    assert.equal(bytes.lastIndexOf(helper), at)
    const swapped = Buffer.from(bytes)
    const where = at + helper.length - 27
    assert.deepEqual(swapped.subarray(where + 4, where + 8), Buffer.from([32, 3, 32, 4]))
    swapped.set([32, 4, 32, 3], where + 4)
    assert.ok(WebAssembly.validate(swapped))
    assert.throws(
        () => verifyTerm(proof(split(swapped).image, schedule, post), undefined, limits),
        /TypeMismatch: in `accepted`/
    )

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

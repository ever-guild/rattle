import assert from 'node:assert/strict'
import { list } from '../proofs/deposit.mjs'
import { verifyTerm } from '../proofs/entry.mjs'
import { split } from '../proofs/image.mjs'
import { imports as instanceImports, instances } from './worker-instances.mjs'

function call(name, slot, target) {
    return `
pub ${name} : Check image site ${slot} ${target}
${name} = (refl, record { entry = refl; wrapper = (refl, refl, refl); expected = refl;
                         selected = refl; worker = (refl, refl, refl) })

abbrev pub ${name}-path : Path image site ${slot} ${target}
${name}-path = inspect image site ${slot} ${target} ${name}

pub ${name}-call : (arg base size : ℕ) (ram : List ℕ) (sp hp lo tls : ℕ) →
    execution image site ${slot} ${target} ${name}-path arg base size ram sp hp lo tls
${name}-call arg base size ram sp hp lo tls =
    enter image site ${slot} ${target} ${name}-path arg base size ram sp hp lo tls
`
}

// Check the two calls separately after allocation
// The recording host supplies the operands and AnTT checks each model schedule
function handoff(spawn, body, target, inner, jobs) {
    assert.deepEqual(jobs.map(([slot]) => slot), [4, 5])
    const [[, address, base, size], [, ptr, region, bytes]] = jobs
    // One size byte followed by a group of two i32 locals
    assert.deepEqual(body.subarray(0, 4), Buffer.from([body.length - 1, 1, 2, 127]))
    // The allocation paths end at the four loads for the host.
    // The final 27 bytes contain those loads, the call and its two replies.
    const setup = body.subarray(4, -27)
    const operand = body.subarray(-18)
    const cleanup = body.subarray(-11)
    const second = `image site 5 ${inner} inner-path ${ptr} request ${region} ${bytes}
        sender [] globals shared 5 ${spawn} setup operand cleanup`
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

abbrev first-args : List ℕ
first-args = [ 4, ${address}, ${base}, ${size} ]

abbrev accepted : WorkerPost.found first-args 5 ${spawn} setup operand cleanup (read image)
accepted = record { function = (refl, refl, refl); instruction = byte omega; binding = refl;
    fits = (omega, (omega, (omega, (omega, tt)))) }

abbrev region-code : WorkerRegion.found setup (read image)
region-code = record {
    exact = refl; pop-body = refl; take = (refl, refl, refl); map = (refl, refl, refl);
    map-body = refl; locked = (refl, refl, refl); memory = refl
  }

pub relay : Helper outer-path.image ${spawn}
relay = attach image outer-path.image outer-path.decoded first-args 5 ${spawn}
    setup operand cleanup accepted region-code

mod _ (request : ℕ) (globals previous : List ℕ) (shared : Shared) where
  abbrev old : Store
  old = record { globals = [ 1, 23, 3, 4 ]; memory = previous }

  abbrev regs : Registers old.globals
  regs = record { stack = 1; heap = 23; limit = 3; tls = 4; layout = refl }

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

  -- Model index 0 is the root and index 1 is the worker requesting a child
  -- The sender skips its own busy slot before it can claim another
  abbrev nested : WorkerPost.Check ${second}
  nested = record { function = (refl, refl, refl); instruction = byte omega; binding = refl;
      fits = (omega, (omega, (omega, (omega, tt)))) }

  abbrev posted : Config
  posted = WorkerPost.offer ${second}

  abbrev answer : Config
  answer = active (frame 1 [ 11 ] [ 1, 99 ] [] []) []
      (record { globals = globals; memory = shared.memory })

  abbrev callback : ℕ → Config
  callback heap =
      let code = implementation inner-path.image ${inner} in
      let wrapper = frame 0 rest [] [ 5, ${ptr}, ${region}, ${bytes} ] [] in
      active (frame 0 code.code [] (${ptr} ∷ zeros code.locals) []) [ wrapper ]
        (record { globals = [ ${region + bytes}, heap, ${region + 240}, ${region} ]; memory = shared.memory })

  mod _ (root : Config) where
    pub nested-job : WorkerPath inner-path.image.guest inner-path.image.imports
        (resting (WorkerPost.pending ${second} [ root, posted ] 1))
        (resting (project [ root, answer ] [] shared (callback inner-path.image.initial.heap)))
    nested-job =
        let ok = WorkerPost.inspect ${second} nested in
        (WorkerPost.grow ${second} ok [ root, posted ] 1 1 refl refl omega refl).path

    abbrev spare : Config
    spare = finished [] (record old { globals = [ 1, 57, 3, 4 ] })

    abbrev two-idle : List Config
    two-idle = [ root, posted, finished [] old, spare ]

    pub first-idle : WorkerPath inner-path.image.guest inner-path.image.imports
        (resting (WorkerPost.pending ${second} two-idle 1))
        (resting (project [ root, answer ] [ spare ] shared (callback 23)))
    first-idle =
        let ok = WorkerPost.inspect ${second} nested in
        (WorkerPost.wake ${second} ok two-idle 1 1 refl omega refl old regs refl).path

    pub cannot-skip : clear two-idle 2 ≡ true → ⊥
    cannot-skip bad = no-idle-before two-idle 2 1 bad omega old refl

    pub earlier-slot : WorkerPath inner-path.image.guest inner-path.image.imports
        (resting (WorkerPost.pending ${second} [ root, finished [] old, posted ] 2))
        (resting (project [ root ] [ answer ] shared (callback 23)))
    earlier-slot =
        let ok = WorkerPost.inspect ${second} nested in
        (WorkerPost.wake ${second} ok [ root, finished [] old, posted ] 2 0 refl omega refl old regs refl).path

    abbrev busy : Config
    busy = active sender [] old

    abbrev occupied : List Config
    occupied = [ root, posted, ${Array(15).fill('busy').join(', ')} ]

    pub at-limit : WorkerPost.Exhausted ${second} occupied 1
    at-limit =
        let ok = WorkerPost.inspect ${second} nested in
        WorkerPost.exhausted ${second} ok occupied 1 refl refl refl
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

function replace(bytes, body, original, replacement) {
    const pattern = Buffer.from(original)
    const at = body.indexOf(pattern)
    assert.ok(at >= 0)
    assert.equal(body.lastIndexOf(pattern), at)
    assert.equal(replacement.length, pattern.length)
    assert.equal(body.buffer, bytes.buffer)
    const changed = Buffer.from(bytes)
    changed.set(replacement, body.byteOffset - bytes.byteOffset + at)
    assert.ok(WebAssembly.validate(changed))
    return changed
}

// A host may cap imported memory below the declared maximum. The same
// guest can then grow by the exact gap or refuse the request entirely.
function mapProbe(bytes, maximum) {
    const memory = new WebAssembly.Memory({ initial: 1, maximum, shared: true })
    function unexpected() {
        assert.fail('Unexpected import in the page allocator')
    }
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
        env: { memory },
        rattle: { abort: unexpected, trap: unexpected, remainder: unexpected, spawn: unexpected },
        sys: { write: unexpected, report: unexpected }
    })
    exports.rattle_init()
    const page = 65536
    const block = 32 * page
    const pages = () => memory.buffer.byteLength / page
    const header = () => new DataView(memory.buffer, 8454144, 16)
    const heap = header().getUint32(4, true)
    const start = Math.ceil(heap / block) * block
    const before = pages()
    header().setUint32(12, 42, true)
    function check(cursor) {
        const view = header()
        assert.deepEqual([0, 4, 8, 12].map(i => view.getUint32(i, true)), [0, cursor, 0, 42])
    }
    for (const n of [0n, 1073741824n, 1073741825n, -1n]) {
        assert.equal(exports.rattle_map(n), 0n)
        assert.equal(pages(), before)
        check(heap)
    }
    const first = exports.rattle_map(1n)
    if (maximum < start / page + 1) {
        assert.equal(first, 0n)
        check(heap)
        assert.equal(pages(), before)
        return 0
    }
    assert.equal(first, BigInt(start))
    check(start + page)
    assert.equal(new DataView(memory.buffer).getUint32(start, true), 0)
    const added = pages() - before
    if (maximum === 4096) {
        assert.equal(exports.rattle_map(65537n), BigInt(start + block))
        check(start + block + 2 * page)
        assert.equal(pages(), before + added)
    }
    return added
}

// Expose the two existing helpers in a copy. Only the export indices change.
// The test calls the original code without scheduling another worker.
function stackProbe(bytes, labels) {
    function expose(file, name, original, helper) {
        const index = labels.indexOf(helper)
        assert.ok(index >= 0 && index < 128)
        const entry = target => [...Buffer.from(name), 0, target]
        return replace(file, file, entry(original), entry(index))
    }
    const first = expose(bytes, 'rattle_map', labels.indexOf('rt.map_pages'), 'rt.spawn')
    const copy = expose(first, 'rattle_thread', labels.indexOf('rattle_thread'), 'rt.region_give')
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 4096, shared: true })
    function unexpected() {
        assert.fail('Unexpected import in the stack helper')
    }
    const posts = []
    function spawn(...args) {
        posts.push(args)
        return 1
    }
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(copy), {
        env: { memory },
        rattle: { abort: unexpected, trap: unexpected, remainder: unexpected, spawn },
        sys: { write: unexpected, report: unexpected }
    })
    exports.rattle_init()
    const address = 8589934634n
    function request(n) {
        assert.equal(exports.rattle_map(4, address, n), 1)
        assert.equal(posts.length, 1)
        const [slot, job, base, size] = posts.pop()
        assert.deepEqual([slot, job], [4, address])
        assert.ok(base > 0 && base + size <= memory.buffer.byteLength)
        return { base, size }
    }
    // The lock, page cursor and free count share three adjacent words.
    // Allocate each stack through the same guest before returning it.
    function header() {
        const view = new DataView(memory.buffer, 8454144, 12)
        return [0, 4, 8].map(offset => view.getUint32(offset, true))
    }
    const regions = Array.from({ length: 33 }, () => request(0n))
    assert.ok(regions.every(region => region.size === 33 * 65536))
    assert.equal(new Set(regions.map(region => region.base)).size, 33)
    const [, cursor] = header()
    assert.deepEqual(header(), [0, cursor, 0])
    for (const [i, region] of regions.entries()) {
        assert.equal(exports.rattle_thread(region.base), Number(i < 32))
        assert.deepEqual(header(), [0, cursor, Math.min(i + 1, 32)])
    }
    for (let i = 31; i >= 0; i--) {
        assert.deepEqual(request(0n), regions[i], 'Expected the last stack returned to the free list')
        assert.deepEqual(header(), [0, cursor, i])
    }
    assert.ok(request(0n).base >= cursor)
    assert.ok(header()[1] > cursor)
    assert.equal(request(1n).size, 65536)
    assert.equal(request(65296n).size, 65536)
    const crossing = request(65297n).size

    // TLS pushes a 1 GiB stack past the page allocator’s size limit.
    // Larger requests fail before the call.
    for (const n of [1073741824n, 1073741825n, -1n]) {
        assert.equal(exports.rattle_map(4, address, n), 0)
        assert.equal(posts.length, 0)
    }
    return crossing
}

// Both monomorphizations print as std::thread::run. The active element
// segment decides which function gets the job at each slot.
export function checkDispatch(bytes, observe, app) {
    const jobs = observe(bytes)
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

abbrev pub image : Image
image = ${image}

abbrev rest : List ℕ
rest = ${list(rest)}

abbrev ty : List ℕ
ty = 17 ∷ 0 ∷ rest

abbrev pub site : Site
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
    const post = handoff(spawn, helper, outer, inner, jobs)
    const schedule = `from RattleWasm.Execution use zeros
from RattleWasm.Machine use Store, Frame, frame, active, finished, Config
from RattleWasmOutput.WorkerTurn use Shared
from RattleWasmOutput.WorkerTransfer use Helper, attach
from RattleWasmOutput.WorkerTable use read
from RattleWasmOutput.WorkerFault use missing
from RattleWasmOutput.WorkerDispatch use implementation
from RattleWasmOutput.ConcurrencySimulation use WorkerSystem, WorkerPath, project, resting
from RattleWasmOutput.Sections use Registers
from RattleWasmOutput.WorkerScan use clear, no-idle-before
from std.Path use ◌≡◌
from std.Bool use true
use RattleWasmOutput.WorkerPost
use RattleWasmOutput.WorkerRegion
`
    const link = instances(app, labels, spawn, jobs, outer, inner)
    verifyTerm(proof(image, schedule + instanceImports, `${link.source}
${post}
pub empty : (ram : List ℕ) (heap : ℕ) → Trap image site 4 ${outer} outer-path 0 12884901892 0 65536 ram heap
empty ram heap = missing image site 4 ${outer} outer-path 0 12884901892 0 65536 ram heap refl

pub beyond : (ram : List ℕ) (heap : ℕ) → Trap image site 4 ${outer} outer-path 7 12884901892 0 65536 ram heap
beyond ram heap = missing image site 4 ${outer} outer-path 7 12884901892 0 65536 ram heap refl
`), link.claim, { ...limits, kit: link.kit })

    for (const change of link.changes)
        assert.throws(() => verifyTerm(change, undefined, limits), /TypeMismatch: in `resolved`/)

    function reject(changed) {
        const updated = split(changed)
        assert.deepEqual(updated.names, names)
        assert.throws(
            () => verifyTerm(proof(updated.image, instanceImports, link.source), undefined, limits),
            /TypeMismatch: in `binary`/
        )
    }

    // Both calls have the same name and signature. Only their indices
    // distinguish the wrappers that carry the two closures.
    const wrap = 'std::lang::rust::thread::spawn::closure-1::FnOnce::call_once'
    const first = labels.indexOf(wrap)
    const second = labels.lastIndexOf(wrap)
    assert.ok(128 <= first && first < second && second < 16384)
    const left = definitions[first - functions]
    const right = definitions[second - functions]
    assert.deepEqual(left.params, right.params)
    assert.deepEqual(left.results, right.results)
    const direct = index => [16, 128 | (index & 127), index >>> 7]
    reject(replace(bytes, definitions[outer - functions].body, direct(first), direct(second)))

    // The first allocation succeeds. The trace and stdout cannot reveal
    // a wrong slot on the retry path.
    const sender = definitions[labels.indexOf('std::thread::try_start') - functions]
    const retry = slot => [66, slot, 33, 17, 32, 1, 33, 18]
    const changed = replace(bytes, sender.body, retry(4), retry(5))
    assert.deepEqual(observe(changed), jobs)
    reject(changed)

    // With 240 bytes of TLS, a request for 65,297 bytes needs two pages.
    // Subtracting one from the padding changes only the boundary case here.
    assert.equal(stackProbe(bytes, labels), 131072)
    const padding = low => [66, low, 129, 4, 124]
    const short = replace(bytes, helper, padding(239), padding(238))
    assert.deepEqual(observe(short), jobs)
    assert.equal(stackProbe(short, labels), 65536)
    function rejectRegion(module) {
        const layout = split(module)
        const damaged = handoff(spawn, layout.definitions[spawn - functions].body, outer, inner, jobs)
        assert.throws(
            () => verifyTerm(proof(layout.image, schedule, damaged), undefined, limits),
            /TypeMismatch: in `region-code`/
        )
    }
    rejectRegion(short)

    // The two workers never fill the list. Reading the wrong slot or
    // notifying zero waiters preserves their output and both host calls.
    const take = definitions[labels.indexOf('rt.region_take') - functions].body
    const stride = bits => [65, bits, 116, 40, 0, 140, 128, 132, 4]
    const wrongSlot = replace(bytes, take, stride(2), stride(3))
    assert.deepEqual(observe(wrongSlot), jobs)
    assert.throws(() => stackProbe(wrongSlot, labels), /Expected the last stack returned/)
    rejectRegion(wrongSlot)

    const wake = count => [65, count, 254, 0, 2, 0, 26]
    const quiet = replace(bytes, take, wake(1), wake(0))
    assert.deepEqual(observe(quiet), jobs)
    rejectRegion(quiet)

    // The guest tries 1,024 pages first. An extra page leaves both
    // addresses intact and changes how much memory the host commits.
    const locked = definitions[labels.indexOf('rt.map_pages.locked') - functions].body
    const growth = low => [65, low, 8, 64, 0]
    const extraPage = replace(bytes, locked, growth(128), growth(129))
    assert.deepEqual(observe(extraPage), jobs)
    assert.equal(mapProbe(bytes, 4096), 1024)
    assert.equal(mapProbe(extraPage, 4096), 1025)
    assert.equal(mapProbe(bytes, 161), 30)
    assert.equal(mapProbe(bytes, 160), 0)
    rejectRegion(extraPage)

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

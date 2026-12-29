import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { mirFiles } from '../driver.mjs'
import { list } from '../proofs/deposit.mjs'
import { libraries, libraryClaim, linkProof, readTables } from '../proofs/libraries.mjs'

const main = 'app::main'
const outer = main + '::closure-2'
const inner = main + '::closure-1'
const rust = 'std::lang::rust::thread::'
const thread = 'std::thread::'
const wrapper = rust + 'spawn::closure-1'
const method = (name) => name + '::FnOnce::call_once'
const shared = rust + 'impl-Shared-T::run'
const run = thread + 'run'
const sender = thread + 'try_start'

const functions = [
    main, rust + 'spawn', thread + 'spawn', thread + 'spawn_with_stack',
    thread + 'start', sender, run, method(wrapper), shared, method(outer), method(inner)
]
const implementations = [wrapper, outer, inner].map((name) => name + '::FnOnce')

function rows(app, files) {
    const registry = new Map()
    const declarations = new Map()
    for (const bytes of [...files, app]) {
        readTables(bytes, registry, (id, name, body) => {
            declarations.set(name.toString(), { id, body })
        })
    }
    function entry(name) {
        const item = registry.get(Buffer.from(name).toString('hex')) ?? declarations.get(name)
        assert.ok(item, 'Missing MIR record for ' + name)
        return item
    }
    function table(keys, replace) {
        return '[ ' + keys.map((name) => {
            const { id, body } = entry(name)
            return `(record { id = ${id}; name = ${list(Buffer.from(name))}; body = ${list(replace(name, body))} })`
        }).join(',\n    ') + ' ]'
    }
    return {
        entry,
        id: (name) => entry(name).id,
        terms(replace) {
            const calls = table(functions, replace)
            const impls = table(implementations, replace)
            return `record { functions = ${calls}; implementations = ${impls} }`
        }
    }
}

// Propose the two specializations. AnTT computes the concrete arguments
// again from the caller, including the two FnOnce implementations.
function specialization(id) {
    const drop = id('core::ops::impl-Drop-for-T')
    return `abbrev worker : ℕ → ℕ → Callee
worker ty fn =
    let task = instance_of ty no_args in
    let value = scalar (int u32) in
    let own = witness_of fn no_args in
    let drop = witness_of ${drop} (to_args [ value ]) in
    let group = instance_of ${id(rust + 'Shared')} (to_args [ value ]) in
    let wrap = instance_of ${id(wrapper)} (to_args [ task, value, own, drop, group, task ]) in
    let impl = witness_of ${id(wrapper + '::FnOnce')} (to_args [ task, value, own, drop ]) in
    let release = witness_of ${drop} (to_args [ scalar unit ]) in
    record { id = ${id(run)}; generic_args = [ scalar unit, wrap, scalar unit, impl, release ] }
`
}

// Each pair gives a statement in a MIR scope and an instruction in a
// WASM function. The receiver of the first call makes the second request.
function tasks(id, labels, helper) {
    function index(name, instance) {
        const slots = labels.flatMap((label, index) => label === name ? [index] : [])
        const count = name.startsWith('app::') ? 1 : 2
        assert.equal(slots.length, count, 'Unexpected number of WASM bodies for ' + name)
        assert.ok(instance < count)
        return slots[instance]
    }
    function point(name, instance = 0) {
        return `record { id = ${id(name)}; index = ${index(name, instance)} }`
    }
    function call(scopes, statement, instruction, target) {
        return `(record { scopes = ${scopes}; statement = ${statement};
                         instruction = ${instruction}; target = ${target} })`
    }
    function task(name, slot, instance) {
        const target = (fn) => point(fn, instance)
        const rustSpawn = target(rust + 'spawn')
        const start = instance === 0 ? call('[ 2 ]', 1, 20, rustSpawn) : call('[]', 2, 18, rustSpawn)
        return `record {
        prepare = [
            ${start},
            ${call('[]', 6, 47, target(thread + 'spawn'))},
            ${call('[]', 0, 21, target(thread + 'spawn_with_stack'))},
            ${call('[]', 4, 53, target(thread + 'start'))},
            ${call('[]', 0, 20, target(sender))}
        ];
        sender = ${target(sender)};
        initial = record { statement = 13; instruction = 83; fn = 14; size = 15;
            locals = record { fn = 16; size = 17; result = 15; source = 0; job = 5 } };
        retry = record { statement = 18; instruction = 130; fn = 17; size = 18;
            locals = record { fn = 21; size = 22; result = 20; source = 0; job = 5 } };
        slot = ${slot}; index = ${index(run, instance)};
        instance = worker ${id(name)} ${id(name + '::FnOnce')};
        calls = [
            ${call('[]', 10, 81, target(method(wrapper)))},
            ${call('[]', 2, 7, target(shared))},
            ${call('[ 0, 4 ]', 4, 51, point(method(name)))}
        ];
        closure = ${point(method(name))}
    }`
    }
    return `record {
    root = ${point(main)}; helper = ${helper};
    outer = ${task(outer, 4, 0)};
    inner = ${task(inner, 5, 1)}
}`
}

function calls(n) {
    return '(refl, refl, '.repeat(n) + '(refl, refl)' + ')'.repeat(n)
}

function verified(keys) {
    return '((refl, refl, refl, refl), '.repeat(keys.length) + 'tt' + ')'.repeat(keys.length)
}

export const imports = `from RattleDenotation.Program use Program
from RattleLanguage.Syntax use unit, int, u32
from RattleLanguage.Types use instance_of, scalar, witness_of, to_args, no_args
from RattleLanguage.Value use Callee
from RattleWasmOutput.MirSubset use Rows, use-rows
from RattleWasmOutput.WorkerSites use names, Labels
from RattleWasmOutput.WorkerInstances use Pair, Both, Separate, Check as Bound
from std.Option use some, none
`

function resolve({ terms, id }, labels, helper, replace = (_, body) => body) {
    const assignment = `record {
        layout = record { fn = refl; size = refl; result = refl; source = refl; job = refl;
                          stack = omega; live = omega; distinct = omega };
        exact = refl; called = λ _. refl
    }`
    const checked = `record { first = λ _. refl; again = λ _. refl; body = λ _. refl;
                              initial = ${assignment}; retry = ${assignment} }`
    return `abbrev pub rows : Rows
rows = ${terms(replace)}

${specialization(id)}
abbrev pub tasks : Pair
tasks = ${tasks(id, labels, helper)}

pub resolved : (p : Program) → Both (use-rows p rows) tasks
resolved p = (${checked}, ${checked})

pub separate : Separate tasks
separate = record { same = refl; through = refl; different = λ eq. omega }
`
}

// Change one selected row at a time. Exercise the MIR checks without
// a file checksum or a WASM module that could also cause a refusal.
function changes(table, labels, helper) {
    function changed(name, edit) {
        const bytes = Buffer.from(table.entry(name).body)
        edit(bytes)
        const substitute = (key, body) => key === name ? bytes : body
        return `from Prim.Native.Nat use ℕ
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl
${imports}
${resolve(table, labels, helper, substitute)}`
    }

    return [
        changed(outer + '::FnOnce', body => {
            const at = body.length - 9
            assert.equal(body.readBigUInt64LE(at), table.id(method(outer)))
            assert.equal(body.at(-1), 0)
            body.writeBigUInt64LE(table.id(method(inner)), at)
        }),
        changed(sender, body => {
            // Keep the callback and size. Pass another raw pointer for the job.
            const args = Buffer.from([0, 16, 0, 5, 0, 17])
            const at = body.indexOf(args)
            assert.ok(at >= 0)
            assert.equal(body.lastIndexOf(args), at)
            body[at + 3] = 3
        })
    ]
}

// Use the observed address, capacity and next cursor in the conclusion.
// The earlier cursor can be anywhere in the same aligned block.
function allocated(name, target, helper, caller, [slot, address, base, size, cursor]) {
    const relay = caller === 0 ? 'relay' : 'nested-relay'
    const args = `image site ${slot} ${target} ${name}-path ${address} ${helper} ${relay} ${caller}`
    return `
pub ${name}-stack : CheckStack ${args} ${base} ${size} ${cursor}
${name}-stack = check-stack ${args} ${base - 1} omega omega omega omega
`
}

export function instances(app, labels, helper, jobs, outer, inner) {
    const files = mirFiles().map((file) => read(file))
    const table = rows(app, files)
    const request = `record { exact = refl; small = omega; local = omega;
                               separate = omega; scratch = omega; near = omega }`
    const target = `record { prepare = ${calls(5)}; first = ${request}; again = ${request};
                              later = omega; after = omega; body = ${calls(3)} }`
    const source = `${resolve(table, labels, helper)}
abbrev labels : Labels
labels = elim (names image) [ | none ↦ [] | some xs ↦ xs ]

pub binary : Bound rows image site tasks
binary = record { entry = refl; start-id = refl; different = refl;
                  labels = labels; symbols = refl;
                  root = ${target}; nested = ${target} }
`
    const [imports, ...mapping] = read(new URL('./worker-mapping.antt', import.meta.url), 'utf8').split('\n\n')
    const claim = `pub mod Proof
${imports}
from Application.Proof use rows, tasks, image, site, outer-path, inner-path, resolved, separate, binary, relay
from Application.Kit use joined
from RattleWasmOutput.WorkerInstances use Certificate, accept
from RattleWasmOutput.MirStartup use Host, target
from RattleWasmOutput.WorkerTransfer use Linked, connect
from RattleWasmOutput.WorkerTable use determined
from std.Path use refl
${libraryClaim(app, libraries(), 'threads')}
${mapping.join('\n\n')}
abbrev nested-relay : Helper inner-path.image ${helper}
nested-relay = subst (λ h. Helper h ${helper})
    (determined image outer-path.image outer-path.decoded inner-path.image inner-path.decoded) relay
${allocated('outer', outer, helper, 0, jobs[0])}
${allocated('inner', inner, helper, 1, jobs[1])}
pub bindings : Certificate rows image site tasks verified joined outer-path inner-path
bindings = record {
    selected = (${verified(functions)}, ${verified(implementations)});
    checked = resolved; separate = separate; binary = accept rows image site tasks outer-path binary
}

pub requests : (host : Host) →
    Linked rows image site tasks verified joined outer-path inner-path bindings relay (target host) refl
requests host =
    connect rows image site tasks verified joined outer-path inner-path bindings relay (target host) refl
`
    return {
        source, claim, kit: linkProof(app, files, 'threads'),
        changes: changes(table, labels, helper)
    }
}

// Run the nested example synchronously with a fresh instance per callback
// and the same memory throughout
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const module = new WebAssembly.Module(readFileSync(0))
const memory = new WebAssembly.Memory({ initial: 1, maximum: 4096, shared: true })
const jobs = []
let output = ''

function unexpected() {
    assert.fail('Unexpected call in the nested worker example')
}

function spawn(slot, address, base, size) {
    assert.ok(jobs.length < 2)
    const view = new DataView(memory.buffer, 8454144, 12)
    assert.equal(view.getUint32(0, true), 0)
    assert.equal(view.getUint32(8, true), 0)
    const cursor = view.getUint32(4, true)
    assert.ok(cursor <= memory.buffer.byteLength)
    jobs.push([slot >>> 0, BigInt.asUintN(64, address).toString(), base >>> 0, size >>> 0, cursor])
    instance().rattle_thread(slot, address, base, size)
    return 1
}

function write(fd, ptr, size) {
    assert.equal(fd, 1n)
    assert.ok(size >= 0n && size <= 3n && ptr >= 0n && ptr + size <= BigInt(memory.buffer.byteLength))
    output += Buffer.from(memory.buffer, Number(ptr), Number(size)).toString()
    assert.ok(output.length <= 3)
    return size
}

function instance() {
    return new WebAssembly.Instance(module, {
        env: { memory },
        rattle: { abort: unexpected, trap: unexpected, remainder: unexpected, spawn },
        sys: { write, report: unexpected }
    }).exports
}

const parent = instance()
parent.rattle_init()
assert.equal(parent._start(), 0)
assert.equal(output, '42\n')
assert.deepEqual(jobs.map(([slot]) => slot), [4, 5])
process.stdout.write(JSON.stringify(jobs))

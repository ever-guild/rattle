import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkLedger } from '../lib/getter/qualification.ts'
import { closure } from '../lib/getter/closure.ts'
import { coverage, origins } from '../lib/getter/coverage.ts'
import { encodings } from '../lib/getter/decode.ts'
import { corpus } from '../lib/getter/corpus.ts'
import { heap } from '../lib/getter/heap.ts'
import { contract, environment, validateProfile } from '../lib/getter/profile.ts'
import { execute } from '../lib/getter/machine.ts'
import type { Candidate } from '../lib/getter/types.ts'

const fixtureDir = join(import.meta.dirname, '../../../tvm-model/fixtures/cp0-getter-v1')
const candidates = corpus().map(({ input }) => execute(input))
const frozen = JSON.parse(readFileSync(join(fixtureDir, 'coverage.json'), 'utf8'))
const eventCount = (runs: Candidate[]) => runs.reduce((n, run) => n + run.trace.events.length, 0)
const decoded = (instruction: Candidate['trace']['events'][number]['instruction']) =>
    typeof instruction === 'string' ? null : instruction

test('reconstructs the frozen getter ledger from the 12 captured executions', () => {
    const result = coverage(candidates)
    assert.deepEqual(result, frozen)
    checkLedger(result, frozen)
    for (const change of [
        (x: typeof result) => x.selectors[0].path.reverse(),
        (x: typeof result) => x.selectors[0].events.splice(0, 1, x.selectors[1].events[0]),
        (x: typeof result) =>
            x.instructions[0].forms[0].events.splice(0, 1, x.instructions[1].forms[0].events[0]),
        (x: typeof result) => (x.instructions[0].target = x.instructions[1].target)
    ]) {
        const altered = structuredClone(result)
        change(altered)
        assert.throws(() => checkLedger(result, altered), /Different getter coverage/)
    }
    assert.equal(result.sites, 230)
    assert.equal(eventCount(candidates), 542)
    assert.equal(
        Object.values(encodings).reduce((n, forms) => n + forms.length, 0),
        61
    )
    assert.equal(result.selectors.length, 14)
    assert.equal(new Set(result.selectors.map(({ contractKey }) => contractKey.split('/')[0])).size, 4)
})

test('rejects a trace that changes the helper route', () => {
    const altered = structuredClone(candidates)
    const run = altered.find((candidate) =>
        candidate.trace.events.some((event) => decoded(event.instruction)?.id === 'CALLDICT')
    )!
    const event = run.trace.events.find((item) => decoded(item.instruction)?.id === 'CALLDICT')!
    const call = decoded(event.instruction)!
    if (call.id !== 'CALLDICT') assert.fail('Expected a helper call')
    event.instruction = { ...call, arg: call.arg + 1 }
    assert.throws(() => coverage(altered), /Outside getter closure/)
})

test('rejects a changed encoding even when its instruction family is retained', () => {
    const altered = structuredClone(candidates)
    const choices = altered.flatMap((run, runIndex) =>
        run.trace.events.flatMap((event, eventIndex) => {
            const instruction = decoded(event.instruction)
            if (instruction?.id !== 'BLKDROP') return []
            return [{ runIndex, eventIndex, instruction }]
        })
    )
    const target = choices.find(({ instruction }) => instruction.hex !== '5f05')
    assert.ok(target, 'fixture should include a second BLKDROP form')
    const event = altered[target.runIndex]!.trace.events[target.eventIndex]!
    const instruction = decoded(event.instruction)!
    if (instruction.id !== 'BLKDROP') assert.fail('Expected BLKDROP')
    event.instruction = { ...instruction, hex: '5f05' }
    assert.throws(() => coverage(altered), /Outside getter closure/)
})

test('detects an omitted executed inline continuation site', () => {
    const altered = structuredClone(candidates)
    let target: { contract: string; position: string } | undefined
    for (const run of candidates) {
        const graph = closure(run.input)
        const h = heap(run.input)
        const ranges = new Set<string>()
        for (const site of graph.sites) {
            const instruction = site.instruction
            if (instruction === 'return' || !['PUSHCONT', 'PUSHCONT_SHORT'].includes(instruction.id)) continue
            ranges.add(
                [
                    site.pc.cell,
                    site.pc.bit + instruction.costBits,
                    site.pc.bit + instruction.span,
                    site.pc.ref
                ].join('/')
            )
        }
        const inlineSite = graph.sites.find((site) => {
            const pc = site.pc
            return (
                ranges.has([pc.cell, pc.bit, pc.end, pc.ref].join('/')) &&
                pc.end < h.cell(pc.cell).bits.length &&
                run.trace.states.some(
                    (state) =>
                        typeof state.pc !== 'string' &&
                        [state.pc.cell, state.pc.bit, state.pc.end, state.pc.ref, state.pc.refEnd].join(
                            '/'
                        ) === [pc.cell, pc.bit, pc.end, pc.ref, pc.refEnd].join('/')
                )
            )
        })
        if (inlineSite) {
            target = {
                contract: run.input.build + '-' + (run.input.account === 'master' ? 'master' : 'user'),
                position: [
                    inlineSite.pc.cell,
                    inlineSite.pc.bit,
                    inlineSite.pc.end,
                    inlineSite.pc.ref,
                    inlineSite.pc.refEnd
                ].join('/')
            }
            break
        }
    }
    assert.ok(target, 'fixture should execute at least one inline continuation site')
    for (const run of altered) {
        const contract = run.input.build + '-' + (run.input.account === 'master' ? 'master' : 'user')
        if (contract !== target.contract) continue
        for (let i = run.trace.events.length - 1; i >= 0; i--) {
            const pc = run.trace.states[i]!.pc
            if (
                typeof pc !== 'string' &&
                [pc.cell, pc.bit, pc.end, pc.ref, pc.refEnd].join('/') === target.position
            ) {
                run.trace.events.splice(i, 1)
                run.trace.states.splice(i, 1)
            }
        }
        run.trace.events.forEach((event, i) => {
            event.index = i
        })
    }
    assert.throws(() => coverage(altered), /Uncovered getter code site/)
})

test('rejects forged model provenance', () => {
    const rows = JSON.parse(readFileSync(join(fixtureDir, 'origins.json'), 'utf8'))
    rows[0].target = 'tvm.GetterStack.notARealDefinition'
    assert.throws(() => origins(rows), /Different getter provenance rows/)
})

test('getter profile and initial registers must describe the machine even with a new file identity', () => {
    validateProfile(contract, environment)
    for (const change of [
        { globalVersion: 18 },
        { gasLimit: '999999' },
        { maxFuel: 129 },
        { libraries: ['test'] },
        { pricing: { ...contract.pricing, reload: 100 } },
        { wire: { ...contract.wire, maxDepth: 65 } },
        { methods: { ...contract.methods, get_asset_principal: 85756 } },
        { instructions: { ...contract.instructions, SWAP: ['02'] } },
        { acceptance: 'accepted' }
    ])
        assert.throws(
            () => validateProfile({ ...contract, ...change }, environment),
            /Different getter profile/
        )

    const altered = structuredClone(environment.registers)
    altered.c7[0][3] = 1750000001
    for (const change of [
        { mode: 60 },
        { seed: '43' },
        { now: 1750000001 },
        { loaded: [0] },
        { committed: true },
        { gas: { ...environment.gas, credit: '1' } },
        { registers: { ...environment.registers, c3: 'empty' } },
        { registers: altered },
        { hostCalls: ['debug'] },
        { unrecognised: true }
    ])
        assert.throws(
            () => validateProfile(contract, { ...environment, ...change }),
            /Different getter initial environment/
        )
})

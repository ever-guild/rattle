import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codeClosure } from '../lib/cells/closure.ts'
import type { Cell } from '../lib/cells/boc.ts'

const bits = (hex: string) =>
    [...Buffer.from(hex, 'hex')].map((byte) => byte.toString(2).padStart(8, '0')).join('')
const cell = (hex: string, refs: number[] = []): Cell => ({ bits: bits(hex), refs })
const right = (fn: () => unknown, code: string, reason: string) =>
    assert.throws(
        fn,
        (error: unknown) =>
            !!error &&
            typeof error === 'object' &&
            'code' in error &&
            error.code === code &&
            'message' in error &&
            String(error.message).includes(reason)
    )

test('collects reachable continuation and TRY handler code independent of runtime flow', () => {
    const rows = [cell('8a', [1]), cell('f2fff2008a8adb30', [2, 3]), cell('807f'), cell('6f23')]
    const closure = codeClosure(rows)
    assert.deepEqual(closure.ids, [
        'PUSHINT_8',
        'PUSHREFCONT',
        'RET',
        'THROW_SHORT',
        'TRY',
        'UNTUPLE',
        'implicit-ret'
    ])
    assert.deepEqual(
        closure.sites.map(({ cell: cellId, bit, ref, id, args, targets }) => ({
            cell: cellId,
            bit,
            ref,
            id,
            args,
            targets
        })),
        [
            { cell: 0, bit: 0, ref: 0, id: 'PUSHREFCONT', args: [], targets: [1] },
            { cell: 0, bit: 8, ref: 1, id: 'implicit-ret', args: [], targets: [] },
            { cell: 1, bit: 0, ref: 0, id: 'TRY', args: [], targets: [] },
            { cell: 1, bit: 16, ref: 0, id: 'THROW_SHORT', args: [0], targets: [] },
            { cell: 1, bit: 32, ref: 0, id: 'PUSHREFCONT', args: [], targets: [2] },
            { cell: 1, bit: 40, ref: 1, id: 'PUSHREFCONT', args: [], targets: [3] },
            { cell: 1, bit: 48, ref: 2, id: 'RET', args: [], targets: [] },
            { cell: 1, bit: 64, ref: 2, id: 'implicit-ret', args: [], targets: [] },
            { cell: 2, bit: 0, ref: 0, id: 'PUSHINT_8', args: [127], targets: [] },
            { cell: 2, bit: 16, ref: 0, id: 'implicit-ret', args: [], targets: [] },
            { cell: 3, bit: 0, ref: 0, id: 'UNTUPLE', args: [3], targets: [] },
            { cell: 3, bit: 16, ref: 0, id: 'implicit-ret', args: [], targets: [] }
        ]
    )
})

test('follows implicit jump refs, not data refs, and de-duplicates physical aliases', () => {
    const implicit = codeClosure([cell('20', [1]), cell('db30')])
    assert.deepEqual(implicit.ids, ['DUP', 'RET', 'implicit-jmpref', 'implicit-ret'])
    assert.deepEqual(
        implicit.sites.map(({ cell: cellId, bit, ref, id, targets }) => ({
            cell: cellId,
            bit,
            ref,
            id,
            targets
        })),
        [
            { cell: 0, bit: 0, ref: 0, id: 'DUP', targets: [] },
            { cell: 0, bit: 8, ref: 0, id: 'implicit-jmpref', targets: [1] },
            { cell: 1, bit: 0, ref: 0, id: 'RET', targets: [] },
            { cell: 1, bit: 16, ref: 0, id: 'implicit-ret', targets: [] }
        ]
    )

    const dataOnly = codeClosure([cell('8889', [1, 2]), cell('20'), cell('db30')])
    assert.deepEqual(dataOnly.ids, ['PUSHREF', 'PUSHREFSLICE', 'implicit-ret'])
    assert.deepEqual(dataOnly.sites[0]!.targets, [])
    assert.equal(
        dataOnly.sites.some((site) => site.cell === 1 || site.cell === 2),
        false
    )

    const aliases = codeClosure([cell('8a8a', [1, 1]), cell('70')])
    assert.equal(aliases.sites.filter((site) => site.cell === 1).length, 2)
    assert.deepEqual(
        aliases.sites.filter((site) => site.cell === 0).map((site) => site.targets),
        [[1], [1], []]
    )
})

test('keeps scanning syntactic tails after RET and THROW', () => {
    const closure = codeClosure([cell('db30f2007f')])
    assert.deepEqual(
        closure.sites.map(({ bit, id, args }) => ({ bit, id, args })),
        [
            { bit: 0, id: 'RET', args: [] },
            { bit: 16, id: 'THROW_SHORT', args: [0] },
            { bit: 32, id: 'PUSHINT_4', args: [-1] },
            { bit: 40, id: 'implicit-ret', args: [] }
        ]
    )
})

test('reports precise locations for unsupported or malformed code edges', () => {
    right(
        () => codeClosure([{ bits: bits('20') + '1', refs: [] }]),
        'UNSUPPORTED_PROFILE',
        'cell 0 bit 8 ref 0'
    )
    right(() => codeClosure([cell('8a')]), 'UNSUPPORTED_PROFILE', 'cell 0 bit 0 ref 0')
    right(() => codeClosure([cell('8a', [1])]), 'INVALID_REQUEST', 'cell 0 refs')
    right(() => codeClosure([]), 'INVALID_REQUEST', 'nonempty physical cell table')
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Failure } from '../lib/data.ts'
import { readCellsFift } from '../../../tvm-model/reference/fift/cells.ts'

const hash = 'ab'.repeat(32)
const fift = (stackValue = 'null', extra = '') =>
    ['EXIT\t0', 'GAS\t123', `C4\t${hash}`, `C5\t${hash}`, 'DEPTH\t1', `STACK\t0\t${stackValue}`, extra]
        .filter(Boolean)
        .join('\n')

const rejected = (stdout: string) => assert.throws(() => readCellsFift(stdout), Failure)

test('projects scalar, cell-like and nested Fift tuple values', () => {
    const observed = readCellsFift(
        fift(`tuple[5]{int:-7,cell:${hash},slice:${hash},builder:${hash},tuple[2]{null,int:9}}`)
    )
    assert.deepEqual(observed, {
        exitCode: 0,
        gasConsumed: '123',
        stack: [
            {
                tuple: [
                    { int: '-7' },
                    { cell: hash },
                    { slice: hash },
                    { builder: hash },
                    { tuple: [{ null: true }, { int: '9' }] }
                ]
            }
        ],
        c4Hash: hash,
        c5Hash: hash,
        committed: 'unobserved'
    })
})

test('reverses indexed stack entries once and preserves the Fift result fields', () => {
    const parsed = readCellsFift(
        [
            'EXIT\t-14',
            'GAS\t0',
            `C4\t${hash}`,
            `C5\t${hash}`,
            'DEPTH\t2',
            'STACK\t0\tint:2',
            'STACK\t1\tint:1'
        ].join('\n')
    )
    assert.deepEqual(parsed.stack, [{ int: '1' }, { int: '2' }])
    assert.equal(parsed.exitCode, -14)
    assert.equal(parsed.gasConsumed, '0')
    assert.equal(parsed.committed, 'unobserved')
})

test('rejects duplicate, malformed, missing and unsupported Fift records', () => {
    const good = fift()
    rejected('')
    rejected(good + '\nEXIT\t0')
    rejected(good.replace('STACK\t0', 'STACK\t1'))
    rejected(good.replace('DEPTH\t1', 'DEPTH\t2'))
    rejected(good.replace(`C4\t${hash}`, `C4\t${hash.toUpperCase()}`))
    rejected(good.replace('null', 'cont:Cont{vmc_quit}'))
    rejected(good + '\nNOPE\tvalue')
    rejected(good.replace('GAS\t123', 'GAS\t0123'))
})

test('rejects malformed or excessive tuple structure and noncanonical values', () => {
    for (const bad of [
        'tuple[2]{int:1}',
        'tuple[1]{int:1,int:2}',
        'tuple[1]{tuple[1]{null}',
        'tuple[0]{null}',
        'int:01',
        'int:1x',
        'nan',
        `cell:${'A'.repeat(64)}`
    ])
        rejected(fift(bad))

    let deep = 'null'
    for (let i = 0; i < 66; i++) deep = `tuple[1]{${deep}}`
    rejected(fift(deep))
})

test('counts empty tuple nodes and permits scalar leaves below exactly 64 wrappers', () => {
    const wrap = (v: string, n: number) => 'tuple[1]{'.repeat(n) + v + '}'.repeat(n)
    readCellsFift(fift(wrap('null', 64)))
    readCellsFift(fift(wrap('tuple[0]{}', 63)))
    rejected(fift(wrap('tuple[0]{}', 64)))
    rejected(fift(wrap('int:7', 65)))
})

import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { CheckFailure, checkProject, sources, stage } from '../lib/consumer.ts'
import { identity } from '../lib/data.ts'
import { checkControls, controls } from '../lib/getter/controls.ts'
import { corpus } from '../lib/getter/corpus.ts'
import { candidate, prepare } from '../lib/getter/gate.ts'
import { inspect, roots } from '../lib/getter/obligations.ts'
import { suite } from '../lib/getter/qualification.ts'
import { instances, batchRoot } from '../lib/getter/witness.ts'

test('the statement binds all seven image literals, the exact method, the trace and the terminal', () => {
    const examples = corpus()
    const c = candidate(examples[0].input, examples)
    const generated = instances([c])
    const { statement } = prepare([c])
    assert.equal(statement.generatedSha256, identity(generated))
    assert.equal(statement.cases[0].requestSha256, identity(c.input))
    assert.equal(statement.cases[0].traceSha256, identity(c.trace))
    assert.equal(statement.cases[0].outcomeSha256, identity(c.outcome))
    assert.equal(Object.keys(generated).filter((k) => k.startsWith('GetterWire')).length, 7)
    assert.match(generated.GetterCase0, /79099 args P\.wire D\.wire/)
    assert.match(generated.GetterBatch, /Q\.Claim Q\.cp0-getter-v1 F\.images Q\.func 19 Q\.evaa-getters-v1/)
    assert.match(generated.GetterCase0, /S\.number \(I\.of_nat 254\)/)
    assert.equal(statement.roots.at(-1), batchRoot)
    const changed = structuredClone(c)
    changed.trace.states[2].stack.reverse()
    assert.notEqual(prepare([changed]).statement.generatedSha256, statement.generatedSha256)
    const other = structuredClone(c)
    other.input.codeBocHex = examples[6].input.codeBocHex
    assert.throws(() => prepare([other]), { status: 2 })
    const duplicate = structuredClone(c)
    duplicate.trace.events[1].index = 0
    assert.throws(() => prepare([duplicate]), /Out-of-order/)
})

const checker = process.env.RATTLE_TVM_ANTT,
    core = process.env.RATTLE_TVM_CORE
if (core) {
    assert.ok(checker, 'Set RATTLE_TVM_ANTT with RATTLE_TVM_CORE')
    const tools = { checker: resolve(checker), core: resolve(core) }
    const { cases } = suite()
    test('both kernels check the 12 getter calls and the consumer reads every link from the checked objects', () => {
        const generated = instances(cases)
        stage(sources([]).files, generated, (dir, audit) => {
            checkProject(
                dir,
                audit,
                tools.checker,
                tools.core,
                ['GetterEffects', 'Getters', ...Object.keys(generated)],
                roots,
                (types, output) => {
                    inspect(types, output, cases)
                    // Use the real object listing. Pinning only the root types
                    // would miss a weaker premise or a new data constructor.
                    const corrupt = (text: string, pattern: RegExp) => {
                        assert.notEqual(text, output)
                        assert.throws(
                            () => inspect(types, text, cases),
                            (e) => e instanceof CheckFailure && e.status === 3 && pattern.test(e.message)
                        )
                    }
                    corrupt(
                        output.replaceAll(
                            '"TvmConsumer.Getters.Reached" = ',
                            '"TvmConsumer.Getters.Reached" = altered '
                        ),
                        /semantics/
                    )
                    corrupt(
                        output.replaceAll(
                            'data "TvmConsumer.Getters.Call" ',
                            'data "TvmConsumer.Getters.Call" altered '
                        ),
                        /semantics/
                    )
                    corrupt(
                        output.replaceAll(
                            '"TvmConsumer.GetterCase11.path4" = ',
                            '"TvmConsumer.GetterCase11.path4" = altered '
                        ),
                        /literal Case11.path4/
                    )
                    corrupt(
                        output.replaceAll(
                            '"TvmConsumer.GetterCase1.s3" = ',
                            '"TvmConsumer.GetterCase1.s3" = altered '
                        ),
                        /literal Case1.s3/
                    )
                    corrupt(
                        output.replaceAll(
                            '"TvmConsumer.GetterWire0.wire" = ',
                            '"TvmConsumer.GetterWire0.wire" = altered '
                        ),
                        /wire literal/
                    )
                    const weakened = new Map(types)
                    weakened.set(
                        'TvmConsumer.Getters.correspondence',
                        types.get('TvmConsumer.Getters.deterministic')!
                    )
                    assert.throws(() => inspect(weakened, output, cases), /Wrong theorem type/)
                    const shifted = new Map(types)
                    shifted.set(batchRoot, types.get(batchRoot)!.replace('79099', '71695'))
                    assert.throws(() => inspect(shifted, output, cases), /Different getter claim/)
                    const debit = structuredClone(cases)
                    debit[2].trace.events[3].charge++
                    assert.throws(() => inspect(types, output, debit), /index or debit/)
                }
            )
        })
    })
    test('each substituted getter statement is refused and reindexing cannot turn a false quotient into a proof', () => {
        const report = checkControls(cases, tools)
        assert.deepEqual(report, controls(cases).report)
    })
}

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { chapters, groups } from './index.mjs'

// Compare the published examples with the scripts and fixtures the build ran
const work = process.argv[2]
const read = file => readFileSync(file, 'utf8')
const pin = read('guide/release.env')
const credit = file => read('guide/cases/credit/' + file)
const proof = file => read('guide/cases/first-proof/' + file + '.sh')
const subshell = script => '(\n' + script + ')\n'
const expected = {
    credit: [
        ['rattle', read(join(work, 'credit/main.rt'))],
        ['bash', subshell(pin + credit('run.sh'))],
        ['text', credit('expected.txt')],
        ['bash', subshell(credit('boundary.sh'))],
        ['text', credit('boundary.txt')],
        ['bash', subshell(pin + credit('proof.sh'))]
    ],
    'first-proof': ['goal', 'finish', 'weaken'].map(step => [
        'bash', pin + '(\n  set -euo pipefail\n' + proof('checker') + proof(step) + ')\n'
    ])
}
const decode = s => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
const page = id => read(join(work, 'site/guide', id))
const index = page('index.html')
for (const [level] of groups) assert.ok(index.includes('>' + level + '</h3>'))
let checked = 0
for (const { id, number } of chapters) {
    const source = page(id + '.html')
    if (number) {
        assert.ok(source.includes('class="outline"') && source.includes('class="answer"'), id)
        assert.ok(source.includes('id="complete"') && index.includes('data-lesson="' + id + '"'), id)
    }
    const md = [...page(id + '.md').matchAll(/^```(\w+)\n([\s\S]*?)^```$/gm)]
    const html = [...page(id + '.html').matchAll(/<pre><code class="language-(\w+)">([\s\S]*?)<\/code><\/pre>/g)]
    const blocks = md.map(([, kind, code]) => [kind, code])
    assert.deepEqual(blocks, html.map(([, kind, code]) => [kind, decode(code)]), 'HTML differs from Markdown in ' + id)
    if (expected[id]) assert.deepEqual(blocks, expected[id], 'Published examples differ from tested files in ' + id)
    for (const [kind, code] of blocks) {
        if (kind !== 'antt') continue
        // Every complete module is checked in a fresh copy of the documented practice project.
        const cwd = join(work, 'example-' + id + '-' + ++checked)
        mkdirSync(cwd)
        execFileSync('bash', [join(work, 'guide/cases/project.sh')], { cwd })
        writeFileSync(join(cwd, 'src/Lib.antt'), code)
        const checker = join(process.env.RATTLE_PREFIX, 'share/rattle', process.env.tag,
            'wasm/support/antt/target/debug/antt')
        execFileSync(checker, ['check', '--no-cache', 'src'], { cwd, stdio: 'inherit' })
    }
}

assert.ok(checked > 0, 'No AnTT examples checked')
console.log('Checked', checked, 'AnTT modules and', chapters.length, 'guide pages')

const landing = read(join(work, 'site/index.html'))
assert.ok(landing.includes('<a href="guide/index.html">Guide</a>'), 'Link the guide from the landing page')
for (const { id } of chapters) {
    assert.ok(page(id + '.html').includes('href="' + id + '.md"'), 'Missing Markdown link for ' + id)
}

const encoded = page('credit.html').match(/data-wasm="([^"]+)"/)[1]
const bytes = Buffer.from(encoded, 'base64')
const report = JSON.parse(read(join(work, 'credit/build.json')))
assert.equal(createHash('sha256').update(bytes).digest('hex'), report.module)
assert.equal(report.proof, 'unchecked')
const trap = () => { throw Error('credit trapped') }
const { instance } = await WebAssembly.instantiate(bytes, {
    rattle: { abort: trap, trap, remainder: (a, b) => a % b },
    ffi: { 'app::limit': id => id === 7n ? 100n : 0n }
})
for (let amount = 1n; amount <= 80n; amount++) {
    assert.equal(instance.exports.credit(7n, 60n, amount), amount <= 40n ? 60n + amount : 60n)
}
console.log('Checked the guide examples and 80 deposits against module', report.module)

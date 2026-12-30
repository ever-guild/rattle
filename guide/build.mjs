import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chapters, links } from './index.mjs'

const work = process.argv[2]
const { revision, tag } = process.env
const root = 'https://github.com/ever-guild/rattle'
const ref = root + '/blob/' + revision + '/'
const read = file => readFileSync(file, 'utf8')
const include = (name, value) => writeFileSync(join(work, 'guide', name + '.md'), value + '\n')
include('links', links(chapters.slice(1), ''))
include('setup', `Use the [prebuilt tools from Rattle ${tag}](${root}/releases/tag/${tag}) on Linux x86-64 with AVX2

Follow the [installation instructions](${ref}docs/index.md#install-the-release) with \`--tag ${tag}\` and include the WASM archive

Keep your project on its own release and use the lesson pin in a separate directory`)
include('references', `- [Rattle language guide](${ref}rattle/docs/GUIDE.md)
- [AnTT primer](${ref}antt/docs/primer.md)
- [WebAssembly evidence](${ref}tools/wasm/README.md#read-the-evidence)`)
include('goals', `[Read more about goals and diagnostics](${ref}antt/docs/primer-goals.md)`)
include('source', `[Rattle source](${ref}tools/wasm/examples/credit/main.rt) · [JavaScript host](${ref}tools/wasm/examples/credit/main.mjs) · [Host assumptions](${ref}tools/wasm/proofs/contracts.json) · [Negative test](${ref}.github/scripts/wasm-check.sh#L196-L217)`)

execFileSync('mdbook', ['build', 'guide'], { cwd: work, stdio: 'inherit' })
const book = join(work, 'guide/book')
const out = join(work, 'site/guide')
cpSync(join(book, 'html'), out, { recursive: true })
for (const file of ['credit.js', 'credit.css']) cpSync('guide/' + file, join(out, file))
const wasm = readFileSync(join(work, 'credit/.rattle-wasm/program.wasm')).toString('base64')
const names = chapters.map(({ id }) => id + '.md').sort()
assert.deepEqual(readdirSync(join(book, 'markdown')).sort(), names, 'Check SUMMARY.md and llms.txt')

for (const { id } of chapters) {
    const md = read(join(book, 'markdown', id + '.md'))
    const path = join(out, id + '.html')
    const html = read(path)
    assert.ok(!md.includes('{{#'), 'Unexpanded include in ' + id)
    for (const [, file] of md.matchAll(/\]\(([a-z0-9-]+\.md)\)/g)) assert.ok(names.includes(file), 'Missing link in ' + id + ' to ' + file)
    const head = `<link rel="alternate" type="text/markdown" href="${id}.md">
<link rel="describedby" type="text/plain" href="../llms.txt">`
    const demo = id === 'credit' ? `<link rel="stylesheet" href="credit.css">
<script defer src="credit.js" data-wasm="${wasm}"></script>` : ''
    const nav = `<p><a href="${id}.md">Markdown</a> · <a href="../llms.txt">llms.txt</a> · ${tag}</p>`
    assert.ok(html.includes('<main>') && html.includes('</head>'), 'Check the mdBook template')
    writeFileSync(path, html.replace('</head>', head + demo + '</head>').replace('<main>', '<main>' + nav))
    writeFileSync(join(out, id + '.md'), md)
}

for (const { id } of chapters) {
    const page = new URL(id + '.html', 'https://example.invalid/rattle/guide/')
    const html = read(join(out, id + '.html'))
    for (const [, href] of html.matchAll(/<(?:a|link|script|iframe|img)\b[^>]*?\s(?:src|href)="([^"]+)"/g)) {
        const url = new URL(href, page)
        if (url.origin !== page.origin) continue
        assert.ok(url.pathname.startsWith('/rattle/'), href)
        const file = join(work, 'site', url.pathname.slice('/rattle/'.length))
        assert.ok(existsSync(file), 'Missing link in ' + id + ' to ' + href)
        if (url.hash) assert.ok(read(file).includes('id="' + decodeURIComponent(url.hash.slice(1)) + '"'), href)
    }
}

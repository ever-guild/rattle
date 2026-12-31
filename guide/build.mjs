import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chapters, groups } from './index.mjs'
import { render } from './reader.mjs'

const work = process.argv[2]
const { revision, tag } = process.env
const root = 'https://github.com/ever-guild/rattle'
const ref = root + '/blob/' + revision + '/'
const read = file => readFileSync(file, 'utf8')
const include = (name, value) => writeFileSync(join(work, 'guide', name + '.md'), value + '\n')
writeFileSync(join(work, 'guide/revision.md'), revision)
include('links', groups.map(([level, list]) => {
    const rows = list.filter(c => c.id !== 'index').map(c =>
        `- [${c.title}](${c.id}.md) — ${c.goal}`)
    return '### ' + level + '\n\n' + rows.join('\n')
}).join('\n\n'))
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
mkdirSync(out)
for (const file of ['credit.js', 'credit.css', 'reader.js', 'reader.css']) cpSync('guide/' + file, join(out, file))
const search = []
const wasm = readFileSync(join(work, 'credit/.rattle-wasm/program.wasm')).toString('base64')
const names = chapters.map(({ id }) => id + '.md').sort()
assert.deepEqual(readdirSync(join(book, 'markdown')).sort(), names, 'Check SUMMARY.md and llms.txt')

for (const chapter of chapters) {
    const { id } = chapter
    const md = read(join(book, 'markdown', id + '.md'))
    const path = join(out, id + '.html')
    const html = read(join(book, 'html', id + '.html'))
    const content = html.match(/<main>([\s\S]*?)<\/main>/)?.[1].trim()
    assert.ok(content, 'Check the mdBook template')
    assert.ok(!md.includes('{{#'), 'Unexpanded include in ' + id)
    for (const [, file] of md.matchAll(/\]\(([a-z0-9-]+\.md)\)/g)) assert.ok(names.includes(file), 'Missing link in ' + id + ' to ' + file)
    writeFileSync(path, render(chapter, content, tag, wasm))
    writeFileSync(join(out, id + '.md'), md)
    search.push([id, chapter.title, md.replace(/\]\([^)]+\)/g, ']').replace(/\s+/g, ' ')])
}

// Use a local script so full-text search works in the extracted archive and the preview sandbox.
writeFileSync(join(out, 'search.js'), 'const guideIndex = ' + JSON.stringify(search) + '\n')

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

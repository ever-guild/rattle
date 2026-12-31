import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'

// Read the chapter order once for the guide and llms.txt
const read = path => readFileSync(path, 'utf8')
export const chapters = []
let level = 'Start'
let number = 0
for (const line of read('guide/src/SUMMARY.md').split('\n')) {
    if (!line || line === '# Summary') continue
    if (line.startsWith('# ')) {
        level = line.slice(2)
        assert.match(level, /^(Start|Easy|Intermediate|Advanced|Expert|Reference)$/)
        continue
    }
    const match = /^(?:- )?\[([^\]]+)\]\(([a-z0-9-]+)\.md\)$/.exec(line)
    assert.ok(match, 'Expected one chapter link in ' + line)
    const [, title, id] = match
    assert.ok(!chapters.some(item => item.id === id), 'Duplicate chapter ' + id)
    const source = read('guide/src/' + id + '.md')
    const [heading, , goal] = source.split('\n')
    if (id !== 'index') assert.equal(heading, '# ' + title)
    assert.ok(goal, 'Missing learning goal in ' + id)
    const lesson = id !== 'index' && level !== 'Reference'
    const blocks = source.match(/^```(antt|bash|rattle)$/gm) ?? []
    const minutes = Math.ceil(source.split(/\s+/).length / 170) + blocks.length * 2
    chapters.push({ id, title, level, goal, minutes, number: lesson ? ++number : null })
}
assert.equal(chapters[0].id, 'index')

export const groups = Object.entries(Object.groupBy(chapters, chapter => chapter.level))

export function links(list, prefix) {
    return list.map(({ title, id }) => '- [' + title + '](' + prefix + id + '.md)').join('\n')
}

const path = 'docs/llms.txt'
const source = read(path)
const group = /^## Learn Rattle\n([\s\S]*?)(?=^## )/gm
const sections = [...source.matchAll(group)]
assert.equal(sections.length, 1, 'Expected one Learn Rattle section')
const intro = sections[0][0].split('\n- [')[0].trimEnd()
const updated = source.replace(group, () => intro + '\n\n' +
    links(chapters, 'https://ever-guild.github.io/rattle/guide/') + '\n\n')
if (process.argv[2] === '--write') writeFileSync(path, updated)
else assert.ok(source === updated, 'Refresh the lesson links with node guide/index.mjs --write')

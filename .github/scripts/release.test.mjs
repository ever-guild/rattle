import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { contributors, notes } from './release-credits.mjs'

const repo = resolve(import.meta.dirname, '../..')

function render(input) {
    const result = spawnSync('awk', ['-f', '.github/scripts/open-antt.awk'], {
        cwd: repo,
        input,
        encoding: 'utf8'
    })
    if (result.error) throw result.error
    return result
}

test('List each open AnTT row once in the release notes', () => {
    const source = readFileSync(resolve(repo, 'antt/docs/soundness-record.md'), 'utf8')
    const expected = source.split('\n')
        .filter(row => /^\| [A-Z]\d[0-9a-z-]* \| /.test(row) && /^open\b/.test(row.split(' | ').at(-1)))
        .map(row => row.split(' ')[1])
    const result = render(source)
    assert.equal(result.status, 0, result.stderr)
    const actual = result.stdout.match(/\b[A-Z]\d[0-9a-z-]*\b/g) ?? []
    assert.deepEqual(actual.sort(), expected.sort())
})

test('Keep the issue history and prose out of the list', () => {
    const record = [
        '- C1, what still fails',
        '| where | reports | causes | open |',
        '| C1 | Dec 1 | a step | F | open (listed) |',
        '| C2 | Dec 2 | another step | F | Dec 3 |',
        '| N3 | Dec 3 | an extension | F | open (listed) |',
        '| E4 | Dec 3 | a name | S | open |',
        '| E5 | Dec 3 | an import | N | open |',
        '| C28 | Oct 4 on | the class with no known instance | - | open (fix) |',
        '| A6 | Dec 3 | a query | Q | open |'
    ].join('\n')
    const result = render(record)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /C1, N3/)
    assert.match(result.stdout, /### Unclassified \(1\)\n\nC28\n/)
    assert.doesNotMatch(result.stdout, /\bC2\b|a step|what still fails/)
    for (const bad of [
        '',
        record + '\n' + record,
        record.replace('| E5 |', '| ? |'),
        record.replace('| F | open (listed)', '| X | open (listed)'),
        record.replace('| - | open (fix)', '| open (fix)'),
        record.replace('| - | open (fix)', '|  | open (fix)')
    ]) {
        const failed = render(bad)
        assert.equal(failed.status, 1)
        assert.equal(failed.stdout, '')
    }
})

test('Attest and publish the same eight release files', () => {
    const workflow = readFileSync(resolve(repo, '.github/workflows/release.yml'), 'utf8')
    const assets = ['rattle-linux-x86_64.tar.gz', 'SHA256SUMS',
        'rattle-tolk-linux-x86_64.tar.gz', 'SHA256SUMS.tolk', 'verification-summary.json',
        'rattle-wasm-linux-x86_64.tar.gz', 'SHA256SUMS.wasm', 'wasm-summary.json']
    const words = text => text.replaceAll('\\\n', ' ').trim().split(/\s+/)
    const subjects = workflow.split('subject-path: |\n')[1].split('\n      - name:')[0]
    const publish = workflow.split('gh release create "$TAG" ')[1].split('--verify-tag')[0]
    assert.deepEqual(words(subjects), assets)
    assert.deepEqual(words(publish), assets)
    assert.ok(workflow.includes('open-antt.awk source/antt/docs/soundness-record.md'))
    assert.ok(workflow.includes('$open_rows'))
    assert.ok(workflow.includes('proof: unchecked'))
})

const repository = 'owner/project'
const previous = '1.0.0-alpha.2'
const tag = '1.0.0-alpha.3'
const account = login => ({ user: { login } })
const commit = (oid, ...nodes) => ({ oid, authors: { totalCount: nodes.length, nodes } })

test('Credit each author and coauthor in the release range once, including imported parents', () => {
    const history = new Map([['merge', 0], ['import', 0], ['test', 2], ['ci', 1], ['fix', 0]])
    const rows = [
        ['import', 'Original', 'User', false],
        ['merge', 'Maintainer', 'User', false],
        ['ci', null, null, true],
        ['test', 'Maintainer', 'User', false],
        ['fix', 'build[bot]', 'Bot', true]
    ]
    const people = contributors(history, rows, ids => {
        assert.deepEqual(ids, ['test', 'ci'])
        return [
            commit('test', account('Maintainer'), account('original'), account('Reviewer')),
            commit('ci', { name: 'ci[bot]' }, account('Maintainer'))
        ]
    })
    const body = notes('Run the same module in five hosts\n', repository, previous, tag, people)
    assert.deepEqual(body.match(/@[\w-]+/g), ['@Maintainer', '@Original', '@Reviewer'])
    assert.ok(body.endsWith('[Changes since 1.0.0-alpha.2](https://github.com/owner/project/compare/1.0.0-alpha.2...1.0.0-alpha.3)\n'))
})

test('Stop before tagging if GitHub omits a commit, adds an earlier author or loses a coauthor', () => {
    const history = new Map([['fix', 1]])
    const rows = [['fix', 'Author', 'User', false]]
    assert.throws(() => contributors(history, []), /Incomplete release history/)
    assert.throws(() => contributors(history, [...rows, ...rows]), /Unexpected commit/)
    assert.throws(() => contributors(history, [['older', 'Prior', 'User', false]]), /Unexpected commit/)
    assert.throws(() => contributors(history, [['fix', null, null, false]]), /identity for fix/)
    const author = account('Author')
    const peer = account('Peer')
    for (const bad of [
        null, commit('other', author, peer), commit('fix', author),
        { oid: 'fix', authors: { totalCount: 3, nodes: [author, peer] } }
    ]) {
        assert.throws(() => contributors(history, rows, () => [bad]), /Incomplete authors for fix/)
    }
    for (const user of [{ name: 'Unknown' }, account('x\n@another')]) {
        assert.throws(() => contributors(history, rows, () => [commit('fix', author, user)]), /identity for fix/)
    }
})

test('Read the last batch of shared commits and credit a human who worked with a bot', () => {
    const ids = Array.from({ length: 51 }, (_, n) => String(n))
    const history = new Map(ids.map(id => [id, 1]))
    const rows = ids.map(id => [id, 'Author', 'User', false])
    const batches = []
    const people = contributors(history, rows, part => {
        batches.push(part.length)
        return part.map(id => commit(id, account('Author'), id === '50' ? account('Peer') : { name: 'ci[bot]' }))
    })
    assert.deepEqual(batches, [50, 1])
    assert.deepEqual(people, ['Author', 'Peer'])
})

test('Keep PR bylines out of the notes and check the range before creating the tag', () => {
    const render = (text, names = []) => notes(text, repository, previous, tag, names)
    assert.throws(() => render('Pull request by @author'), /contributor names/)
    assert.throws(() => render('## Contributors'), /contributor names/)
    assert.throws(() => render('Release', ['User', 'USER']), /duplicate/)
    assert.throws(() => notes('Release', repository, tag, tag, []), /tags/)
    assert.doesNotMatch(render('Release'), /Contributors/)
    const workflow = readFileSync(resolve(repo, '.github/workflows/release.yml'), 'utf8')
    const publish = workflow.split('\n  publish:\n').at(-1)
    assert.doesNotMatch(workflow, /--generate-notes/)
    assert.match(publish, /fetch-depth: 0/)
    const inputs = readFileSync(resolve(repo, 'ci.bzl'), 'utf8').split('"notes": [')[1].split(']')[0]
    assert.ok(inputs.includes('".github/scripts/release-credits.mjs"'))
    assert.ok(publish.includes('previous=$(gh api "repos/$GH_REPO/releases/latest" --jq .tag_name)'))
    assert.match(publish, /node \.github\/scripts\/release-credits\.mjs "\$previous"[^\n]*> release-notes\.md/)
    assert.match(publish, /--notes-file release-notes\.md/)
    assert.ok(publish.indexOf('release-credits.mjs') < publish.indexOf('git/refs" --method POST'))
    const text = publish.split('<<NOTES\n')[1].split('\n          NOTES\n')[0]
    assert.doesNotMatch(text, /\.(?:\s|$)|—|@[a-z0-9]/i)
    assert.ok(text.includes('--tag $TAG'))
})

// Include the original parents of imports and resolve Co-authored-by trailers.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const version = /^\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?$/
const login = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i

function check(condition, message) {
    if (!condition) throw new Error(message)
}

function git(...args) {
    return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

export function commits(previous, revision) {
    check(version.test(previous) && /^[a-f0-9]{40}$/.test(revision), 'Check the release range')
    check(git('rev-parse', '--is-shallow-repository') === 'false', 'Fetch the full release history')
    const start = git('rev-parse', '--verify', 'refs/tags/' + previous + '^{commit}')
    git('merge-base', '--is-ancestor', start, revision)
    const format = '%H %(trailers:key=co-authored-by,keyonly,separator=%x20)'
    const range = git('log', '--no-show-signature', '--format=' + format, start + '..' + revision)
    check(range, 'No changes since ' + previous)
    return new Map(range.split('\n').map(line => {
        const [id, ...trailers] = line.trimEnd().split(' ')
        return [id, trailers.length]
    }))
}

// GitHub can resolve a commit author in REST while GitActor.user is null.
function authors(repository, previous, revision) {
    const route = 'repos/' + repository + '/compare/' + previous + '...' + revision + '?per_page=100'
    const fields = '.commits[] | [.sha, .author.login, .author.type, (.commit.author.name | endswith("[bot]"))] | @json'
    const output = execFileSync('gh', ['api', '--paginate', route, '--jq', fields], { encoding: 'utf8' })
    return output.trimEnd().split('\n').map(row => JSON.parse(row))
}

function queryAuthors(repository, ids) {
    const [owner, name] = repository.split('/')
    const fields = ids.map((id, i) => `c${i}: object(oid: "${id}") {
        ... on Commit { oid authors(first: 100) { totalCount nodes { name user { login } } } }
    }`)
    const query = `query($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) { ${fields.join('\n')} }
    }`
    const data = execFileSync('gh', ['api', 'graphql', '--input', '-'], {
        input: JSON.stringify({ query, variables: { owner, name } }),
        encoding: 'utf8'
    })
    const response = JSON.parse(data)
    check(!response.errors?.length, 'Could not read the commit authors')
    return ids.map((_, i) => response.data.repository['c' + i])
}

export function contributors(history, rows, coauthors) {
    const people = new Map()
    const seen = new Set()
    function add(id, handle) {
        check(handle && login.test(handle), 'Check the GitHub identity for ' + id)
        const key = handle.toLowerCase()
        if (!people.has(key)) people.set(key, handle)
    }
    for (const [id, handle, type, bot] of rows) {
        check(history.has(id) && !seen.has(id), 'Unexpected commit ' + id)
        seen.add(id)
        if (type === 'Bot' || (!handle && bot)) continue
        add(id, handle)
    }
    check(seen.size === history.size, 'Incomplete release history')

    const shared = [...history.keys()].filter(id => history.get(id) > 0)
    for (let offset = 0; offset < shared.length; offset += 50) {
        const ids = shared.slice(offset, offset + 50)
        const batch = coauthors(ids)
        for (const [i, id] of ids.entries()) {
            const commit = batch[i]
            const authors = commit?.authors
            check(commit?.oid === id && authors?.nodes?.length === 1 + history.get(id) &&
                authors.nodes.length === authors.totalCount, 'Incomplete authors for ' + id)
            // The first actor is the primary author already resolved by REST.
            for (const { name, user } of authors.nodes.slice(1)) {
                if (/\[bot\]$/i.test(user?.login ?? name)) continue
                add(id, user?.login)
            }
        }
    }
    return [...people.values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
}

export function participants(repository, previous, revision) {
    const history = commits(previous, revision)
    return contributors(history, authors(repository, previous, revision), ids => queryAuthors(repository, ids))
}

export function notes(text, repository, previous, tag, people) {
    check(version.test(previous) && version.test(tag) && previous !== tag, 'Check the release tags')
    check(text.trim() && !text.includes('## Contributors') && !/@[a-z0-9]/i.test(text),
        'Keep contributor names in the release credits')
    const compare = 'https://github.com/' + repository + '/compare/' + previous + '...' + tag
    check(people.every(person => login.test(person)) && new Set(people.map(person => person.toLowerCase())).size === people.length,
        'Invalid or duplicate release contributor')
    const names = people.map(person => '@' + person).join(', ')
    const credits = names ? '\n\n## Contributors\n\n' + names : ''
    return text.trimEnd() + credits + '\n\n[Changes since ' + previous + '](' + compare + ')\n'
}

if (import.meta.main) {
    const { GH_REPO, GITHUB_SHA, TAG } = process.env
    const previous = process.argv[2]
    const people = participants(GH_REPO, previous, GITHUB_SHA)
    process.stdout.write(notes(readFileSync(0, 'utf8'), GH_REPO, previous, TAG, people))
}

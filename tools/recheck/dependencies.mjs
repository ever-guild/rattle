import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { parseUnique } from '../tolk/src/json.ts'
import { requireCheck, sha256 } from './read.mjs'

// Show a candidate before review. Only the release job checks for maintainer approval.
export function dependencies(candidate, profile, name, log) {
    const { baseline, digest } = candidate
    requireCheck(baseline.format === 'rattle-release-proofs-v1' && digest === sha256(JSON.stringify(baseline)),
        'Unknown or changed proof reference')
    requireCheck(Object.hasOwn(baseline.profiles, profile), 'No such profile')
    const proof = baseline.profiles[profile]
    const root = proof.roots.find(row => row.name === name)
    requireCheck(root, 'No such proof in ' + profile)

    // The paths above this line can differ between runners. Keep the actual
    // receipt bodies in the log even where a portable manifest masks them.
    const lines = log.trimEnd().split('\n')
    const checked = lines.findIndex(line => /^checked: [1-9]\d* items?$/.test(line))
    requireCheck(checked > 0 && Number(lines[checked].split(' ')[1]) === proof.items &&
        sha256(lines.slice(checked + 1).join('\n')) === proof.hashes, 'Different proof log for ' + profile)
    const begin = '-- root-hashes-v1 ' + JSON.stringify(name) + ' ' + root.graph.count
    const start = lines.indexOf(begin, checked + 1)
    const end = start + root.graph.count + 1
    requireCheck(start > checked && lines.lastIndexOf(begin) === start && lines[end] === '-- end-root-hashes-v1',
        'Missing or incomplete dependency graph for ' + name)
    return [root.statement, lines[start - 1], ...lines.slice(start, end + 1)].join('\n')
}

if (import.meta.main) {
    const { values } = parseArgs({ options: Object.fromEntries(
        ['reference', 'profile', 'root', 'log'].map(key => [key, { type: 'string' }])) })
    const candidate = parseUnique(readFileSync(values.reference, 'utf8'))
    const text = dependencies(candidate, values.profile, values.root, readFileSync(values.log, 'utf8'))
    console.error('Candidate ' + candidate.digest + ' at ' + candidate.baseline.revision)
    console.log(text)
}

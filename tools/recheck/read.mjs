import { deepStrictEqual } from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync } from 'node:fs'
import { basename } from 'node:path'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
// The text of a native proof closure can exceed 100 MiB.
const chunk = Buffer.allocUnsafe(256 * 1024)
export function digest(path) {
    const hash = createHash('sha256')
    const fd = openSync(path, 'r')
    try {
        for (;;) {
            const size = readSync(fd, chunk)
            if (!size) return hash.digest('hex')
            hash.update(chunk.subarray(0, size))
        }
    } finally {
        closeSync(fd)
    }
}

export function requireCheck(condition, message) {
    if (!condition) throw new Error(message)
}

export function elaboration(log, files) {
    const rows = [...log.matchAll(/^(.+\.antt): (\d+) declaration\(s\) admitted, (\d+) rejected, (\d+) with holes$/gm)]
    const total = log.match(/^antt-project.json: 1 library checked together: (\d+) module\(s\), (\d+) declaration\(s\) admitted, 0 not, in /m)
    requireCheck(total && rows.length === Number(total[1]) && rows.length > 0, 'Incomplete source check')
    if (files) {
        const admitted = rows.map(([, file]) => file).sort()
        deepStrictEqual(admitted, [...files].sort(), 'Different AnTT source files')
    }
    let declarations = 0
    for (const [, file, admitted, rejected, holes] of rows) {
        requireCheck(!Number(rejected) && !Number(holes), `Rejected declarations or holes in ${file}`)
        declarations += Number(admitted)
    }
    requireCheck(declarations === Number(total[2]) && declarations > 0, 'Missing declarations')
    requireCheck(!/\b(?:[1-9]\d* (?:axioms?|holes?|item\(s\) on trust)|skipped|not checked|incomplete)\b/im.test(log), 'The check skipped input or relied on trust')
    return { modules: rows.length, declarations }
}

// An application records the installed toolchain and build report in its
// receipt. checkProject checks the full term against those files. Preserve
// the type and every other dependency, including the presence of each row.
export function applicationClosure(body) {
    const seen = new Set()
    let receipt
    const rows = body.map(line => {
        const match = line.match(/^-- content hash of "Application\.(expected|Kit\.produced)": ([a-f0-9]{64}) ([a-f0-9]{64})$/)
        if (!match) return line
        const [, name, type, value] = match
        requireCheck(!seen.has(name), 'Repeated application receipt')
        seen.add(name)
        receipt ??= { type, value }
        requireCheck(type === receipt.type && value === receipt.value, 'Different application receipts')
        return line.slice(0, -value.length) + '<build receipt>'
    })
    requireCheck(seen.has('expected'), 'Missing expected application receipt')
    return sha256(rows.join('\n'))
}

// Read the graph printed after each statement. A definition used only by
// the proof can be absent from the statement's own list of dependencies.
export function checkedRoots(output, claim) {
    const lines = output.trimEnd().split('\n')
    const plain = []
    const graphs = []
    const roots = Object.keys(claim.roots)
    const receipt = claim.application && lines.find(line =>
        line.startsWith('-- content hash of "Application.expected": '))?.split(': ').at(-1)
    const begin = lines.findIndex(line => /^checked: [1-9]\d* items?$/.test(line))
    requireCheck(begin > 0, 'Missing checked item count')
    for (let at = 0; at < lines.length; at++) {
        const line = lines[at]
        requireCheck(!/^-- (?:root-hashes|end-root-hashes|def |data |record )/.test(line),
            'Unexpected dependency graph row')
        plain.push(line)
        if (!line.startsWith('-- it rests on ')) continue
        const name = roots[graphs.length]
        const count = Number(line.match(/^-- it rests on (\d+) other items?;/)?.[1]) + 1
        requireCheck(name && Number.isSafeInteger(count) && count > 0 && count <= lines.length - at &&
            lines[++at] === '-- root-hashes-v1 ' + JSON.stringify(name) + ' ' + count,
            'Incomplete dependency graph for ' + name)
        const rows = []
        const keys = new Set()
        for (let i = 0; i < count; i++) {
            const row = lines[++at]
            const match = row?.match(/^-- (def|data|record) ("[^"\r\n]+") ([a-f0-9]{64})(?: ([a-f0-9]{64}))?$/)
            requireCheck(match && (match[1] === 'def') === Boolean(match[4]), 'Malformed graph item for ' + name)
            const [, kind, term, type, value] = match
            const key = kind + ' ' + term
            requireCheck(!keys.has(key), 'Repeated dependency for ' + name)
            keys.add(key)
            if (claim.application && (term === '"Application.expected"' || term === '"Application.Kit.produced"')) {
                requireCheck(kind === 'def' && type + ' ' + value === receipt, 'Different receipt in graph for ' + name)
                rows.push(row.slice(0, -value.length) + '<build receipt>')
            } else {
                rows.push(row)
            }
        }
        requireCheck(keys.has('def ' + JSON.stringify(name)), 'Missing root definition for ' + name)
        requireCheck(lines[++at] === '-- end-root-hashes-v1', 'Unterminated dependency graph for ' + name)
        graphs.push({ count, digest: sha256(rows.join('\n')) })
    }
    requireCheck(graphs.length === roots.length, 'Missing dependency graphs')
    const result = coreResult(plain.join('\n'), { ...claim, hashes: true })
    for (const [i, statement] of result.statements.entries()) statement.graph = graphs[i]
    result.contents = sha256(lines.slice(begin + 1).join('\n'))
    return result
}

// Read the two kernel reports and the statement that follows each closure.
// A successful process alone does not say which declarations it checked.
export function coreResult(output, { roots, native, files, hashes, background = [], copies = {}, closure, application = false }) {
    const lines = output.trimEnd().split('\n')
    let i = 0
    const kernels = []
    const names = files.map(file => basename(file.path))
    requireCheck(new Set(names).size === names.length, 'Repeated proof input')
    for (const [name, count] of Object.entries(copies)) {
        requireCheck(names.includes(name) && Number.isSafeInteger(count) && count > 0, 'Unknown repeated input ' + name)
    }
    for (const name of ['new', 'proved']) {
        requireCheck(lines[i++] === 'kernel: ' + name, `Missing ${name} kernel`)
        let checked = 0
        for (const { path, count } of files) {
            const line = lines[i++]
            const prefix = JSON.stringify(path) + ': '
            const match = line?.slice(prefix.length).match(/^([1-9]\d*) modules? checked(?:; left for last: [1-9]\d* large proofs?)?; not checked: 0 files with statements alone, (\d+) second files? with the same items; not read: /)
            // The checker compares repeated items in the native library exports before it counts them.
            const repeats = copies[basename(path)] ?? 0
            requireCheck(line?.startsWith(prefix) && Number(match?.[2]) === repeats &&
                Number(match?.[1]) + repeats === count, `Incomplete ${name} check for ${path}`)
            checked += Number(match[1])
        }
        kernels.push({ name, checked })
    }
    const items = Number(lines[i++]?.match(/^checked: ([1-9]\d*) items?$/)?.[1])
    requireCheck(items > 0 && lines.at(-1) === 'passed', 'Missing kernel verdict')
    const body = lines.slice(i)
    const nativeReport = body.filter(line => line.startsWith('native extensions enabled:'))
    requireCheck(nativeReport.length === 1 && nativeReport[0].startsWith('native extensions enabled: ' + native.join(', ') + ';'), 'Unexpected native extensions')
    const marker = '-- what has no proof, with all that it mentions'
    const context = body.slice(0, body.indexOf(nativeReport[0]))
    const hasBackground = context.includes(marker)
    requireCheck(hasBackground === (background.length > 0), 'Unexpected library axioms')
    if (!hashes) {
        const axioms = body.filter(line => line.startsWith('axiom ')).map(line => line.split('"')[1])
        requireCheck(JSON.stringify(axioms) === JSON.stringify(background), 'Unapproved axiom')
    }
    const statements = []
    for (const [index, assumptions] of body.entries()) {
        if (!assumptions.startsWith('-- it rests on ')) continue
        const name = Object.keys(roots)[statements.length]
        requireCheck(name && /^-- it rests on \d+ other items?; items that took an answer from native code: \d+; axioms: none$/.test(assumptions), `Unexpected assumptions for ${name}`)
        const text = body[index - 1]
        if (hashes) {
            const row = text.match(/^-- content hash of the statement of "([^"]+)": ([a-f0-9]{64}); \d+ level parameters?$/)
            requireCheck(row?.[1] === name, `Missing statement hash for ${name}`)
            requireCheck(row[2] === roots[name], `Statement changed for ${name}`)
            statements.push({ name, hash: row[2], assumptions })
        } else {
            requireCheck(text.startsWith(JSON.stringify(name) + ' ') && text.includes(' : '), `Missing statement for ${name}`)
            statements.push({ name, text, assumptions })
        }
    }
    requireCheck(statements.length > 0 && statements.length === Object.keys(roots).length, 'Missing proof root')
    const contents = sha256(body.join('\n'))
    const pinned = hashes && application ? applicationClosure(body) : contents
    if (hashes) requireCheck(pinned === closure, 'Checked dependency closure changed')
    return { kernels, items, statements, contents, pinned }
}

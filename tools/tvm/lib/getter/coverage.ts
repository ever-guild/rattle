import { Ajv2020 } from 'ajv/dist/2020.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonical, digest, hash, identity, model, read, requireEvidence } from '../data.ts'
import { coverageFile } from '../inventory.ts'
import { decodeBoc } from './boc.ts'
import { closure, linkTrace, type Site } from './closure.ts'
import { fixtures, type Example } from './corpus.ts'
import { encodings, ids, type Decoded } from './decode.ts'
import { schema } from './validate.ts'
import { batchRoot } from './witness.ts'
import type { Candidate } from './types.ts'

type LedgerRow = {
    id: string
    family: string
    cp: number
    prefix: number
    checkLen: number
    skipLen: number
    since: number | null
}
type Origin = { file: string; symbol: string; sha256: string }
type Link = { id: string; lean: Origin; ton: Origin; target: string }
const validOrigins = new Ajv2020().compile<Link[]>(schema('origins'))
const all = [...ids, 'implicit-ret', 'halt']
export function origins(rows: unknown, sources?: string) {
    requireEvidence(
        validOrigins(rows) && canonical(rows.map((r) => r.id)) === canonical(all),
        'Different getter provenance rows'
    )
    for (const { id, lean, ton, target } of rows) {
        const [, file, name] = target.split('.')
        const src = readFileSync(join(model, 'antt/src', file + '.antt'), 'utf8')
        requireEvidence(src.includes('pub ' + name + ' :'), 'Missing model declaration for ' + id)
        if (!sources) continue
        for (const [repo, origin] of [
            ['ton', ton],
            ['tvm-lean', lean]
        ] as const) {
            const path = join(sources, repo, origin.file)
            requireEvidence(
                digest(path) === origin.sha256 && readFileSync(path, 'utf8').includes(origin.symbol),
                'Different ' + repo + ' source for ' + id
            )
        }
    }
    return rows
}

export function programs(examples: Example[]) {
    const wire = (hex: string) => {
        const { cells, rootHash, byteLength, depth } = decodeBoc(hex)
        return { sha256: hash(Buffer.from(hex, 'hex')), rootHash, byteLength, depth, cells: cells.length }
    }
    return examples.map(({ input, acton }) => {
        const { codeBocHex, dataBocHex, ...params } = input
        return {
            ...params,
            code: wire(codeBocHex),
            data: wire(dataBocHex),
            requestSha256: identity(input),
            acton
        }
    })
}

// Several catalogue entries carry a left-aligned prefix in the entire
// skip width. XCHG_0I starts at 02 and describes a range, not a 0x2 prefix.
export function checkEncoding(d: Decoded, r: LedgerRow) {
    const bits = BigInt('0x' + d.hex)
        .toString(2)
        .padStart(d.span, '0')
    const code = parseInt(bits.slice(0, r.skipLen), 2)
    const prefix = r.prefix >= 2 ** r.checkLen ? r.prefix >>> (r.skipLen - r.checkLen) : r.prefix
    const matches =
        d.id === 'XCHG_0I'
            ? r.prefix === 2 && r.checkLen === 4 && code >= 2 && code <= 15
            : parseInt(bits.slice(0, r.checkLen), 2) === prefix
    requireEvidence(
        matches &&
            r.id === d.id &&
            r.cp === 0 &&
            (r.since ?? 0) <= 19 &&
            d.span === 4 * d.hex.length &&
            d.costBits === r.skipLen,
        'Getter catalogue encoding ' + d.id
    )
    const word =
        d.id === 'PUSHCONT_SHORT' ? d.hex.slice(0, 2) : d.id === 'PUSHCONT' ? d.hex.slice(0, 4) : d.hex
    requireEvidence(encodings[d.id].includes(word), 'Unlisted getter form ' + d.id)
    return word
}

export function coverage(cases: Candidate[], sources?: string) {
    const links = origins(read(join(fixtures, 'origins.json')), sources)
    const catalogue = read<LedgerRow[]>(coverageFile)
    const rows = new Map(catalogue.map((x) => [x.id, x]))
    requireEvidence(
        rows.size === 919 && ids.length === 44 && ids.every((id) => rows.has(id)),
        'Missing getter catalogue ID'
    )
    // Distinguish the same selector in the user and master programs, and
    // distinguish inline continuation bounds even in a shared code cell.
    const expected = new Set<string>(),
        reached = new Set<string>()
    const variants = new Map<string, Map<string, string[]>>()
    const routes = new Map<string, { path: number[]; events: string[] }>()
    const closures = []
    for (const c of cases) {
        const { input: x, trace: t } = c
        requireEvidence(
            c.outcome.kind === 'halt' && t.requestSha256 === identity(x),
            'Incomplete getter ' + x.case
        )
        const graph = closure(x)
        const contract = x.build + '-' + (x.account === 'master' ? 'master' : 'user')
        const key = (s: Site) =>
            contract + '/' + [s.owner, s.pc.cell, s.pc.bit, s.pc.end, s.pc.ref, s.pc.refEnd].join('/')
        for (const s of graph.sites) expected.add(key(s))
        closures.push({ case: x.case, graph })
        const bound = linkTrace(c, graph)
        for (const [i, e] of t.events.entries()) {
            const site = bound[i],
                at = x.case + '#' + i
            if (site) reached.add(key(site))
            const d = e.instruction
            const id = typeof d === 'string' ? (d === 'halt' ? 'halt' : 'implicit-ret') : d.id
            if (typeof d !== 'string') checkEncoding(d, rows.get(id)!)
            const word = typeof d === 'string' ? id : d.hex
            const group = variants.get(id) ?? new Map<string, string[]>()
            const events = group.get(word) ?? []
            events.push(at)
            group.set(word, events)
            variants.set(id, group)
            if (e.lookup?.width === 19) {
                const k = contract + '/' + e.lookup.key
                const r = routes.get(k) ?? { path: e.lookup.path, events: [] }
                requireEvidence(canonical(r.path) === canonical(e.lookup.path), 'Changed selector path ' + k)
                r.events.push(at)
                routes.set(k, r)
            }
        }
        for (const r of graph.routes)
            requireEvidence(
                t.events.some((e) => e.lookup?.width === 19 && e.lookup.key === String(r.selector)),
                'Unchecked helper ' + x.case + '/' + r.selector
            )
    }
    requireEvidence(
        expected.size === 230 && [...expected].every((k) => reached.has(k)),
        'Uncovered getter code site'
    )
    const instructions = links.map(({ id, target }, index) => {
        const group = variants.get(id)
        requireEvidence(group?.size, 'Unreached getter instruction ' + id)
        const r = rows.get(id)
        const forms = [...group]
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([word, events]) => ({ word, events }))
        if (r) {
            const patterns = encodings[id as Decoded['id']]
            requireEvidence(
                patterns.length === group.size &&
                    patterns.every((p) => forms.some((x) => x.word.startsWith(p))),
                'Missing getter variant ' + id
            )
        }
        return { id, family: r?.family ?? 'implicit', origin: index, target, forms }
    })
    return {
        version: 19,
        sites: expected.size,
        closureSha256: identity(closures),
        root: batchRoot,
        references: ['lean', 'fift', 'acton'],
        step: 'TvmConsumer.Getters.correspondence',
        instructions,
        selectors: [...routes].map(([contractKey, record]) => ({ contractKey, ...record }))
    }
}

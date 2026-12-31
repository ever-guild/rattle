import { canonical, requireEvidence } from '../data.ts'
import { decode, supported, type Decoded } from './decode.ts'
import { heap, search, type Heap } from './heap.ts'
import type { Request, Cursor, Candidate, Lookup } from './types.ts'

export type Site = { owner: number | 'dispatcher'; pc: Cursor; instruction: Decoded | 'return' }
export type Route = { selector: number; lookup: Lookup; callers: Cursor[] }
export type Closure = { sites: Site[]; routes: Route[] }

const position = (c: Cursor) => [c.cell, c.bit, c.end, c.ref, c.refEnd].join('/')

// Scan the actual dispatcher, not the trace. Every admitted selector must
// have a leaf, so the THROW fallback cannot run. A CALLDICT starts again
// at c3. Inspect both inline arms even when an input only takes one.
export function closure(input: Request, h: Heap = heap(input)): Closure {
    const sites: Site[] = [],
        routes = new Map<number, Route>()
    const add = (owner: Site['owner'], pc: Cursor) => {
        const instruction = decode(h.cell(pc.cell), pc)
        sites.push({ owner, pc, instruction })
        supported(sites.length <= 512, 'Getter instruction closure exceeds 512 sites')
        return instruction
    }
    let entry = h.start(0)
    const dispatcher = (id: Decoded['id']) => {
        const d = add('dispatcher', entry)
        supported(d !== 'return' && d.id === id, 'Missing ' + id + ' in getter dispatcher')
        entry = { ...entry, bit: entry.bit + d.span }
    }
    dispatcher('SETCP')
    dispatcher('DICTPUSHCONST')
    const [root, rest] = h.link(entry)
    entry = rest
    dispatcher('DICTIGETJMPZ')

    function scan(selector: number, start: Cursor) {
        let pc = start
        for (;;) {
            const d = add(selector, pc)
            if (d === 'return') return
            supported(
                d.id !== 'DICTIGETJMPZ' && d.id !== 'DICTPUSHCONST',
                'Unexpected dynamic getter dispatcher'
            )
            const next = { ...pc, bit: pc.bit + d.span }
            if (d.id === 'CALLDICT') visit(d.arg, pc)
            if (d.id === 'PUSHCONT' || d.id === 'PUSHCONT_SHORT') {
                scan(selector, { ...pc, bit: pc.bit + d.costBits, end: next.bit, refEnd: pc.ref })
            }
            pc = next
        }
    }
    function visit(selector: number, caller?: Cursor) {
        const known = routes.get(selector)
        if (known) {
            if (caller) known.callers.push(caller)
            return
        }
        const lookup = search(h, root, BigInt(selector), 19, () => {})
        supported(lookup.leaf, 'Missing 19-bit dispatcher selector ' + selector)
        routes.set(selector, { selector, lookup, callers: caller ? [caller] : [] })
        scan(selector, lookup.leaf)
    }
    visit(input.methodId)
    return { sites, routes: [...routes.values()] }
}

export function linkTrace(c: Candidate, graph: Closure) {
    const sites = new Map(graph.sites.map((s) => [position(s.pc), s]))
    requireEvidence(sites.size === graph.sites.length, 'Duplicated static getter site')
    const { events, states } = c.trace
    return events.map(({ index, instruction, lookup }, i) => {
        const pc = states[i].pc
        const msg = c.input.case + ' event ' + i
        requireEvidence(index === i, 'Out-of-order ' + msg)
        if (instruction === 'halt') {
            requireEvidence(pc === 'quit' && lookup === null, 'Unexpected halt at ' + msg)
            return null
        }
        const site = typeof pc !== 'string' ? sites.get(position(pc)) : undefined
        requireEvidence(
            site && canonical(instruction) === canonical(site.instruction),
            'Outside getter closure at ' + msg
        )
        if (instruction !== 'return' && instruction.id === 'DICTIGETJMPZ') {
            const route = graph.routes.find((r) => String(r.selector) === lookup?.key)
            requireEvidence(
                route && canonical(route.lookup) === canonical(lookup),
                'Different dispatcher path at ' + msg
            )
            const caller = i - 3
            if (caller < 0)
                requireEvidence(route.selector === c.input.methodId && i === 2, 'Different method at ' + msg)
            else {
                const prev = events[caller].instruction
                requireEvidence(
                    typeof prev !== 'string' &&
                        prev.id === 'CALLDICT' &&
                        prev.arg === route.selector &&
                        route.callers.some((p) => canonical(p) === canonical(states[caller].pc)),
                    'Different helper at ' + msg
                )
            }
        }
        return site
    })
}

import { ToolError } from './types.ts'

export type Event = {
    id: string
    after?: string[]
    delay?: number
} & ({ input: string } | { from: string; index: number; role: 'request' | 'notification' | 'return' })

function invalid(detail: string): never {
    throw new ToolError(2, 'DELIVERY_ORDER', detail)
}

export function deliveryPlan(events: Event[], cap: number, selected?: string[]) {
    const ids = events.map((e) => e.id)
    if (
        !ids.length ||
        ids.length > 12 ||
        new Set(ids).size !== ids.length ||
        !Number.isInteger(cap) ||
        cap < 1 ||
        cap > 64
    )
        invalid('Expected 1 to 12 distinct events and 1 to 64 schedules')
    const consumed = new Set<string>()
    const requirements = events.map((event) => {
        const deps = new Set(event.after ?? [])
        if ('from' in event) {
            deps.add(event.from)
            const key = event.from + '/' + event.index
            if (consumed.has(key)) invalid('Duplicate receipt ' + key)
            consumed.add(key)
        }
        let mask = 0
        for (const dependency of deps) {
            const i = ids.indexOf(dependency)
            if (i < 0) invalid('Unknown dependency ' + dependency)
            mask |= 1 << i
        }
        return mask
    })
    const ready = (mask: number, index: number) =>
        index >= 0 && !(mask & (1 << index)) && (mask & requirements[index]) === requirements[index]
    const all = (1 << events.length) - 1
    if (selected) {
        let mask = 0
        for (const id of selected) {
            const i = ids.indexOf(id)
            if (!ready(mask, i)) invalid('Unexpected delivery ' + id)
            mask |= 1 << i
        }
        if (mask !== all) invalid('Incomplete selected order')
        return { total: 1, orders: [selected], scope: 'single-order' }
    }
    // Count suffixes by the set of events already delivered, even when enumeration stops early
    const counts = new Map<number, number>([[all, 1]])
    function count(mask: number): number {
        if (counts.has(mask)) return counts.get(mask)!
        let total = 0
        for (const i of events.keys()) if (ready(mask, i)) total += count(mask | (1 << i))
        counts.set(mask, total)
        return total
    }
    const total = count(0)
    if (!total) invalid('Cyclic delivery order')
    const orders: string[][] = []
    function visit(prefix: string[], mask: number) {
        if (mask === all) orders.push(prefix)
        for (const i of ids.keys()) {
            if (orders.length === cap) return
            if (ready(mask, i)) visit([...prefix, ids[i]], mask | (1 << i))
        }
    }
    visit([], 0)
    return { total, orders, scope: 'declared-events' }
}

import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { Address, Cell, CellType } from '@ton/core'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { inside } from './acton.ts'
import { checkHistory, checkReferences } from './snapshot-history.ts'
import { snapshotSchema } from './snapshot-types.ts'
import { parseUnique } from './json.ts'
import { propertySchema } from './properties.ts'
import { snapshotVersionsSchema } from './snapshot-versions.ts'
import { sha } from './proof.ts'
import { ToolError } from './types.ts'
import type { Snapshot, Boc, SnapshotCase, RawStep, LoadedCase } from './snapshot-types.ts'

const text = { type: 'string', minLength: 1 }
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }
const decimal = { type: 'string', pattern: '^(0|[1-9][0-9]{0,77})$' }
const clock = { type: 'integer', minimum: 1, maximum: 4294967295 }
const object = (properties: Record<string, unknown>, optional: string[] = []) => ({
    type: 'object',
    properties,
    additionalProperties: false,
    required: Object.keys(properties).filter((k) => !optional.includes(k))
})
const boc = object({ file: text, sha256: hash, hash })
const history = object({
    version: { const: 1 },
    shardAccount: boc,
    config: boc,
    block: object({
        workchain: { enum: [-1, 0] },
        shard: { type: 'string', pattern: '^[a-f0-9]{16}$' },
        seqno: { type: 'integer', minimum: 0, maximum: 4294967295 },
        rootHash: hash,
        fileHash: hash
    })
})
const account = object({
    type: { const: 'active' },
    network: text,
    address: text,
    balance: decimal,
    code: boc,
    data: boc,
    origin: object({ source: text, capturedAt: text, block: text, lastTransaction: text }, [
        'block',
        'lastTransaction'
    ])
})
const message = object(
    {
        sender: text,
        destination: text,
        value: decimal,
        bounce: { type: 'boolean' },
        body: boc,
        envelope: boc
    },
    ['envelope']
)
export const snapshotCaseSchema = object(
    {
        id: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' },
        clock,
        account,
        history,
        libraries: { type: 'array', minItems: 1, maxItems: 256, items: boc },
        saved: object({ file: text, sha256: hash }),
        messages: { type: 'array', minItems: 1, maxItems: 256, items: message }
    },
    ['clock', 'saved', 'history', 'libraries']
)
const field = object({
    path: { type: 'string', pattern: '^/[^/]+(/[^/]+)*$' },
    when: { enum: ['always', 'sent'] },
    sources: { type: 'array', uniqueItems: true, items: { enum: ['model', 'local', 'saved'] } }
})
export const validSteps = new Ajv2020().compile<RawStep[]>({
    type: 'array',
    minItems: 1,
    maxItems: 256,
    items: object(
        {
            lt: decimal,
            raw_transaction: text,
            shard_account_before: text,
            shard_account: text,
            actions: { anyOf: [text, { type: 'null' }] },
            vmLog: text
        },
        ['vmLog']
    )
})
const valid = new Ajv2020().compile<Snapshot>(
    object(
        {
            schema: { const: snapshotSchema },
            profile: { enum: ['ton-snapshot-v1', 'ton-snapshot-phases-v1'] },
            reconcileFees: { type: 'boolean' },
            emulator: object({ acton: { const: '1.2.1' }, clock, seed: decimal }),
            model: text,
            rule: text,
            ruleCheck: object({
                definition: { type: 'string', pattern: '^[a-z][a-z0-9_]*$' },
                spec: text,
                proof: text
            }),
            properties: propertySchema,
            decoder: text,
            versions: snapshotVersionsSchema,
            requiredFields: { type: 'array', minItems: 1, maxItems: 256, items: field },
            assumptions: { type: 'array', items: text },
            cases: { type: 'array', minItems: 1, maxItems: 64, items: snapshotCaseSchema }
        },
        ['rule', 'ruleCheck', 'properties', 'model', 'decoder', 'versions', 'requiredFields', 'reconcileFees']
    )
)

export function local(root: string, name: string, missing: 2 | 5 = 2) {
    let file: string
    try {
        file = realpathSync(resolve(root, name))
    } catch (e) {
        if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? ''))
            throw new ToolError(missing, 'SNAPSHOT_MISSING', name)
        throw e
    }
    if (!inside(realpathSync(root), file)) throw new ToolError(2, 'SNAPSHOT_PATH', name)
    return file
}

export function manifest(data: string) {
    let v: unknown
    try {
        v = parseUnique(data)
    } catch (e) {
        throw new ToolError(2, 'SNAPSHOT_JSON', String(e))
    }
    if (!valid(v)) throw new ToolError(2, 'SNAPSHOT_PROFILE', JSON.stringify(valid.errors))
    if (v.versions ? v.model || v.decoder || v.rule : !v.model || !v.decoder)
        throw new ToolError(2, 'SNAPSHOT_PROFILE', 'Use model and decoder together or select versions')
    for (const version of v.versions ?? [])
        for (const { interval, source } of version.rules)
            if ((interval.from ?? 0) > (interval.through ?? 4294967295))
                throw new ToolError(2, 'RULE_INTERVAL', source)
    if (v.profile !== 'ton-snapshot-phases-v1' && v.reconcileFees !== undefined)
        throw new ToolError(2, 'SNAPSHOT_PROFILE', 'reconcileFees requires ton-snapshot-phases-v1')
    const paths = new Set<string>()
    for (const { path, when, sources } of v.requiredFields ?? []) {
        const send = /^\/sends\/(0|[1-9][0-9]*)\/[^/]+$/.test(path)
        if (
            paths.has(path) ||
            !sources.includes('model') ||
            !sources.includes('local') ||
            (when === 'sent' && !send) ||
            (/^\/sends(?:\/|$)/.test(path) && !send)
        )
            throw new ToolError(2, 'SNAPSHOT_FIELD', path)
        paths.add(path)
    }
    const ids = validateCases(v)
    if (v.ruleCheck && !v.rule) throw new ToolError(2, 'RULE_MISSING', 'ruleCheck requires rule')
    const names = new Set<string>()
    for (const p of v.properties ?? []) {
        if (names.has(p.id) || p.scope.cases?.some((id) => !ids.has(id)))
            throw new ToolError(2, 'SNAPSHOT_PROPERTY', p.id)
        names.add(p.id)
    }
    return v
}

export function validateCases(
    v: Pick<Snapshot, 'cases' | 'emulator' | 'requiredFields'> & {
        profile: Snapshot['profile'] | 'ton-trace-v1'
    }
) {
    const ids = new Set<string>()
    function address(value: string) {
        try {
            const a = Address.parse(value)
            if (!a.workChain) return a
        } catch {
            // Report the original address for both parse and workchain errors
        }
        throw new ToolError(2, 'SNAPSHOT_ADDRESS', value)
    }
    if (BigInt(v.emulator.seed) >= 1n << 256n) throw new ToolError(2, 'SNAPSHOT_RANGE', 'seed')
    for (const c of v.cases) {
        const a = address(c.account.address)
        if (
            c.saved &&
            v.profile !== 'ton-snapshot-phases-v1' &&
            !v.requiredFields?.some((f) => f.sources.includes('saved'))
        )
            throw new ToolError(2, 'SNAPSHOT_FIELD', 'No field requests saved evidence for ' + c.id)
        if (ids.has(c.id)) throw new ToolError(2, 'DUPLICATE_CASE', c.id)
        ids.add(c.id)
        if (BigInt(c.account.balance) >= 1n << 120n) throw new ToolError(2, 'SNAPSHOT_RANGE', 'balance')
        for (const m of c.messages) {
            address(m.sender)
            if (!a.equals(address(m.destination))) throw new ToolError(2, 'SNAPSHOT_DESTINATION', c.id)
            if (BigInt(m.value) >= 1n << 120n) throw new ToolError(2, 'SNAPSHOT_RANGE', 'value')
        }
    }
    return ids
}

function loadBoc(root: string, b: Boc, missing: 2 | 5, code = false) {
    const bytes = readFileSync(local(root, b.file, missing))
    const actual = sha(bytes)
    if (actual !== b.sha256) throw new ToolError(5, 'SNAPSHOT_DIGEST', b.file, { expected: b.sha256, actual })
    try {
        const roots = Cell.fromBoc(bytes)
        if (
            roots.length === 1 &&
            (!roots[0].isExotic || (code && roots[0].type === CellType.Library)) &&
            roots[0].hash().toString('hex') === b.hash
        )
            return roots[0]
    } catch {
        // Identify the file even when the BoC parser fails
    }
    throw new ToolError(5, 'SNAPSHOT_CELL', b.file)
}

export function loadLibraries(root: string, libraries: Boc[]) {
    const seen = new Set<string>()
    return libraries.map((lib) => {
        if (seen.has(lib.hash)) throw new ToolError(2, 'SNAPSHOT_LIBRARY_DUPLICATE', lib.hash)
        seen.add(lib.hash)
        try {
            return loadBoc(root, lib, 5)
        } catch (e) {
            if (!(e instanceof ToolError)) throw e
            throw new ToolError(
                e.exit,
                e.code.replace('SNAPSHOT_', 'SNAPSHOT_LIBRARY_'),
                lib.hash + ' ' + lib.file,
                { ...e.details, requested: lib.hash }
            )
        }
    })
}

export function loadCase(root: string, spec: SnapshotCase, missing: 2 | 5 = 2): LoadedCase {
    function savedSteps(file: string, digest: string) {
        const bytes = readFileSync(local(root, file, 5))
        if (sha(bytes) !== digest) throw new ToolError(5, 'SNAPSHOT_DIGEST', file)
        try {
            const rows = parseUnique(bytes.toString())
            if (validSteps(rows) && rows.length <= spec.messages.length) return rows
        } catch {
            // Report the pinned file for malformed or duplicate keys
        }
        throw new ToolError(5, 'SNAPSHOT_EVIDENCE', file)
    }
    const c: LoadedCase = {
        spec,
        history: spec.history && {
            shardAccount: loadBoc(root, spec.history.shardAccount, 5),
            config: loadBoc(root, spec.history.config, 5)
        },
        libraries: spec.libraries && loadLibraries(root, spec.libraries),
        saved: spec.saved && savedSteps(spec.saved.file, spec.saved.sha256),
        code: loadBoc(root, spec.account.code, missing, true),
        data: loadBoc(root, spec.account.data, missing),
        envelopes: spec.messages.map((m) => m.envelope && loadBoc(root, m.envelope, 5)),
        bodies: spec.messages.map((m) => loadBoc(root, m.body, missing))
    }
    checkHistory(c)
    checkReferences(
        [c.code, c.data, ...c.bodies, ...(c.libraries ?? [])],
        new Set(spec.libraries?.map((b) => b.hash))
    )
    return c
}

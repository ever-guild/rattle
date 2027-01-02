import { spawnSync } from 'node:child_process'
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { deepStrictEqual } from 'node:assert'
import { checkedRoots, coreResult, digest, requireCheck, sha256 } from './read.mjs'

export function inventory(root, onlyModules = false) {
    const rows = []
    function visit(dir) {
        for (const name of readdirSync(dir).sort()) {
            const file = join(dir, name)
            const stat = lstatSync(file)
            if (stat.isDirectory()) {
                // antt-core reads this directory and long/. The records/ subdirectory holds cache history.
                if (!onlyModules || file === join(root, 'long')) visit(file)
                continue
            }
            const path = relative(root, file)
            if (stat.isSymbolicLink() && !onlyModules) {
                const link = readlinkSync(file)
                requireCheck(!link.startsWith('/') && resolve(dir, link).startsWith(root + '/'), 'External link ' + path)
                rows.push([path, { link }])
            } else {
                requireCheck(stat.isFile(), 'Unexpected entry ' + path)
                if (!onlyModules || name.endsWith('.oantt')) rows.push([path, digest(file)])
            }
        }
    }
    visit(root)
    requireCheck(rows.length > 0, 'No ' + (onlyModules ? 'modules' : 'inputs') + ' in ' + root)
    return { count: rows.length, hash: sha256(JSON.stringify(rows)), rows }
}

export function unchanged(expected, actual, label) {
    requireCheck(expected.hash === actual.hash, 'Changed inputs for ' + label)
}

function write(file, value) {
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

// Keep the exit code and both streams even when the first step fails.
export class Evidence {
    constructor(out, bin, jobs = 2, timeout = 1800000) {
        this.out = resolve(out)
        mkdirSync(dirname(this.out), { recursive: true })
        mkdirSync(this.out)
        this.bin = resolve(bin)
        this.jobs = String(jobs)
        this.timeout = timeout
        const node = { path: process.execPath, version: process.version, sha256: digest(process.execPath) }
        this.data = { status: 'pending', tools: { node }, steps: [], checks: {} }
    }

    stage(name) {
        this.data.stage = name
    }

    record(name, value) {
        write(join(this.out, name + '.json'), value)
    }

    tool(name, path = join(this.bin, name)) {
        this.stage(name + ' version')
        const hash = digest(path)
        const version = this.run(name + '-version', path, ['--version']).stdout.trim()
        requireCheck(version.startsWith(name + ' '), 'Missing version for ' + name)
        this.data.tools[name] = { path, sha256: hash, version }
        return path
    }

    verifyTools() {
        for (const [name, tool] of Object.entries(this.data.tools)) {
            requireCheck(digest(tool.path) === tool.sha256, 'Changed ' + name)
        }
    }

    run(id, command, args, { cwd = this.out, cache, expected = 0, timeout = this.timeout } = {}) {
        this.stage(id)
        const step = { id, command, args, cwd, cache, expected, timeout }
        this.data.steps.push(step)
        const log = stream => join(this.out, id + '.' + stream)
        const stdout = openSync(log('out'), 'wx')
        const stderr = openSync(log('err'), 'wx')
        const env = { ...process.env }
        delete env.ANTT_CACHE_DIR
        if (cache) env.ANTT_CACHE_DIR = cache
        const start = Date.now()
        let result
        try {
            result = spawnSync(command, args, {
                cwd, env, timeout, killSignal: 'SIGKILL', stdio: ['ignore', stdout, stderr]
            })
        } finally {
            closeSync(stdout)
            closeSync(stderr)
        }
        Object.assign(step, {
            elapsedMs: Date.now() - start, exit: result.status, signal: result.signal,
            stdout: digest(log('out')), stderr: digest(log('err'))
        })
        if (result.error) throw result.error
        requireCheck(!result.signal && result.status === expected && result.status !== 3,
            'Expected exit ' + expected + ', got ' + (result.signal ?? result.status) + ' in ' + id)
        return { stdout: readFileSync(log('out'), 'utf8'), stderr: readFileSync(log('err'), 'utf8') }
    }

    check(id, claim, dirs, cwd = this.out, limits = []) {
        this.stage(id + ' exports')
        const snapshots = dirs.map(path => inventory(resolve(cwd, path), true))
        const files = dirs.map((path, i) => ({ path, count: snapshots[i].count }))
        this.record(id + '-inputs', snapshots)
        const core = this.data.tools['antt-core'].path
        const args = ['--kernel', 'both', '--allow-native-ext', claim.native.join(','), '-j', this.jobs, ...limits]
        if (claim.background) args.push('--allow-axioms', claim.background.join(','))
        for (const name of Object.keys(claim.roots)) args.push('--show', name)
        const reports = []
        for (const hashes of [true, false]) {
            const cmd = [...args, ...(hashes ? ['--hashes', '--root-hashes-v1'] : []), ...dirs]
            const log = this.run(id + (hashes ? '-hash' : '-text'), core, cmd, { cwd })
            const report = hashes ? checkedRoots(log.stdout, { ...claim, files })
                : coreResult(log.stdout, { ...claim, files, hashes })
            reports.push(report)
            dirs.forEach((dir, i) => unchanged(snapshots[i], inventory(resolve(cwd, dir), true), dir))
        }
        const [hash, text] = reports
        deepStrictEqual(hash.kernels, text.kernels)
        requireCheck(hash.items === text.items, 'Kernel item counts differ')
        const roots = hash.statements.map((item, index) => {
            const statement = text.statements[index]
            requireCheck(item.assumptions === statement.assumptions, 'Different assumptions for ' + item.name)
            return { ...item, text: statement.text }
        })
        return {
            kernels: hash.kernels, items: hash.items, roots, native: claim.native, closure: hash.pinned,
            background: claim.background ?? [], copies: claim.copies ?? {}, hashes: hash.contents, text: text.contents
        }
    }

    accept(name, first, second) {
        this.stage(name + ' comparison')
        requireCheck(first && second, 'Missing check for ' + name)
        deepStrictEqual(first, second, 'Different kernel reports for ' + name)
        requireCheck(!Object.hasOwn(this.data.checks, name), 'Repeated check for ' + name)
        this.data.checks[name] = first
        const count = first.roots.length
        console.log(name + ' passed for ' + count + (count === 1 ? ' statement' : ' statements'))
    }

    finish(required, status = 'passed') {
        this.stage('coverage')
        requireCheck(required.length > 0, 'No required proofs')
        deepStrictEqual(Object.keys(this.data.checks).sort(), [...required].sort(), 'Missing required proof')
        this.verifyTools()
        requireCheck(status === 'passed' || status === 'pass-complete', 'Invalid finish status')
        requireCheck(this.data.steps.every(step => !step.args.includes('--dev-axioms')),
            'Development evidence is ineligible for release')
        const compiler = this.data.tools.rattle
        this.data.release_eligible = !compiler ||
            (this.data.scope === 'release candidate' && compiler.version === this.data.revision)
        this.data.status = status
        delete this.data.stage
        this.record('report', this.data)
    }

    fail(error) {
        this.data.release_eligible = false
        this.data.status = 'blocked'
        this.data.reason = error.message.slice(0, 2048)
        this.record('report', this.data)
        console.error(this.data.stage + ' failed. ' + this.data.reason)
        process.exitCode = 1
    }
}

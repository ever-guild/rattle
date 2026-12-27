import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { commandTimeoutMinutes } from './wasm.mjs'

const workflow = readFileSync(resolve(import.meta.dirname, '../../.github/workflows/release.yml'), 'utf8')

function job(name) {
    const jobs = workflow.split(/^jobs:\s*$/m)[1]
    assert.ok(jobs, 'Missing release jobs')
    const start = jobs.search(new RegExp(`^  ${name}:\\s*$`, 'm'))
    assert.notEqual(start, -1, `Missing ${name} job`)
    const tail = jobs.slice(start)
    const next = tail.slice(1).search(/^  [a-z][a-z0-9_-]*:\s*$/m)
    return next === -1 ? tail : tail.slice(0, next + 1)
}

test('Recheck every application group against the verified archive and same-revision kernel', () => {
    const applications = job('applications')
    assert.match(applications, /needs: \[prepare, verified, promote, proofs\]/)
    for (const use of [applications, job('attest'), job('publish')]) {
        assert.match(use, /inputs\.candidate_run == '' && needs\.verified\.result == 'success'/)
        assert.match(use, /inputs\.candidate_run != '' && needs\.promote\.result == 'success'/)
        assert.match(use, /needs\.proofs\.result == 'success'/)
    }
    assert.match(job('proofs'), /inputs\.candidate_run != '' && needs\.promote\.result == 'success'/)
    assert.ok(applications.includes('group: [entry, fare, credit, seconds, sequence, echo]'))
    assert.ok(applications.includes('pass: [0]'))
    const large = ['order', 'declined', 'counter']
    const includes = [...applications.matchAll(/- \{ group: (\w+), pass: (\d+) \}/g)]
    assert.deepEqual(includes.map(([, group, pass]) => group + '-' + pass),
        large.flatMap(group => [group + '-1', group + '-2']))
    assert.match(applications, /name: tolk\s+path: candidate/)
    assert.match(applications, /source docs\/install[\s\S]*?verify_archive candidate "\$GITHUB_SHA" "\$wasm" "\$wasm_sums" REVISION[\s\S]*?NODE_VERSION/)
    assert.match(applications, /verify_wasm candidate "\$GITHUB_SHA" "\$PWD"/)
    assert.match(applications, /node-version: \$\{\{ steps\.archive\.outputs\.node-version \}\}/)
    assert.ok(applications.includes('[[ $version =~ ^v24\\.[0-9]+\\.[0-9]+$ ]]'))
    assert.match(applications, /name: release-kernels\s+path: \$\{\{ runner\.temp \}\}\/kernel/)
    const run = applications.slice(applications.indexOf('node tools/recheck/wasm.mjs'))
    for (const arg of ['--dir "$RUNNER_TEMP/wasm"', '--revision "$GITHUB_SHA"', '--bin "$RUNNER_TEMP/kernel"',
        '--group "$GROUP"', '"${split[@]}"']) assert.ok(run.includes(arg), arg)
    assert.ok(applications.includes('--attempt "$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$GROUP-$PASS"'))
    assert.match(applications, /if: success\(\)\s+with:\s+name: wasm-pass-.*\n\s+path: .*\/report\.json/)
    assert.doesNotMatch(applications, /if: matrix\.pass != 0/)
    const step = applications.match(/^        timeout-minutes: (\d+)$/m)
    assert.equal(Number(step?.[1]), 330)
    assert.equal(commandTimeoutMinutes, Number(step[1]) - 15)
    assert.match(applications, /if: always\(\)[\s\S]*?\*\*\/\*\.out[\s\S]*?\*\*\/\*\.err[\s\S]*?\*\*\/\*\.json/)
    assert.match(applications, /if-no-files-found: error/)
    const recheck = readFileSync(resolve(import.meta.dirname, 'wasm.mjs'), 'utf8')
    assert.match(recheck, /group === 'fare' \? \['tickets', 'tickets35'\]/)
})

test('Compare only the exports made on this attempt before attesting the archives', () => {
    const pair = job('application-pairs')
    assert.ok(pair.includes('needs: applications'))
    assert.ok(pair.includes("needs.applications.result == 'success'"))
    assert.ok(pair.includes('pattern: wasm-pass-${{ github.run_attempt }}-*'))
    assert.ok(pair.includes('verify_archive candidate "$GITHUB_SHA" "$wasm" "$wasm_sums" REVISION'))
    assert.ok(pair.includes('for group in order declined counter; do'))
    assert.ok(pair.includes('node tools/recheck/split.mjs'))
    for (const pass of [1, 2]) {
        assert.ok(pair.includes('"$prefix-' + pass + '/report.json"'))
        assert.ok(pair.includes('--worker' + pass + ' "$group-' + pass + '"'))
        assert.ok(pair.includes('--attempt' + pass + ' "$attempt-' + pass + '"'))
    }
    for (const jobName of ['attest', 'publish']) {
        assert.match(job(jobName), /needs: \[[^\]]*application-pairs[^\]]*\]/)
        assert.ok(job(jobName).includes("needs.application-pairs.result == 'success'"))
    }
})

test('Require application rechecks before attestation and publication', () => {
    const attest = job('attest')
    const publish = job('publish')
    assert.match(attest, /needs: \[[^\]]*applications[^\]]*\]/)
    assert.match(attest, /needs\.applications\.result == 'success'/)
    assert.match(publish, /needs: \[[^\]]*applications[^\]]*\]/)
    assert.match(publish, /needs\.applications\.result == 'success'/)
})

test('Require the separately approved proof reference before signing the archives', () => {
    const proofs = job('proofs')
    const apps = job('applications')
    const pair = job('application-pairs')
    assert.match(proofs, /name: proof-review-.*\n\s+path: .*\/proofs\/\*\/report\.json/)
    assert.match(apps, /if: success\(\)\s+with:\s+name: wasm-pass-/)
    assert.match(pair, /name: proof-review-.*\n\s+path: proof-review/)
    assert.match(pair, /RATTLE_PROOF_BASELINE_SHA256: \$\{\{ vars\.RATTLE_PROOF_BASELINE_SHA256 \}\}/)
    assert.match(pair, /node tools\/recheck\/approval\.mjs[\s\S]+--out pairs\/reference\.json/)
    assert.doesNotMatch(pair, /continue-on-error|gh variable set/)
    assert.match(pair, /if: always\(\)\s+with:\s+name: wasm-pairs-/)
    for (const name of ['attest', 'publish'])
        assert.match(job(name), /needs\.application-pairs\.result == 'success'/)
})

test('Keep the same-revision kernel artifact at the existing proof gate', () => {
    const proofs = job('proofs')
    assert.match(proofs, /Build both checkers from this revision[\s\S]*?cargo build --locked -p antt --bin antt -p antt-core --bin antt-core/)
    assert.match(proofs, /application rechecks below consume the same-revision core built here/)
    assert.match(proofs, /name: release-kernels[\s\S]*?path: antt\/target\/debug\/antt-core/)
})

test('Run the P1 case gate independently and retain its exact-test evidence', () => {
    const gate = job('p1-cases')
    const proofs = job('proofs')
    const applications = job('applications')
    assert.match(gate, /needs: prepare/)
    assert.match(gate, /timeout-minutes: 360\s+steps:/)
    assert.match(gate, /timeout-minutes: 330\s+run: node tools\/recheck\/gate\.mjs/)
    assert.ok(gate.includes('name: antt-p1-gate-${{ github.run_id }}-${{ github.run_attempt }}'))
    assert.match(gate, /permissions:\s+contents: read\s+actions: read/)
    assert.match(gate, /node tools\/recheck\/gate\.mjs --out "\$RUNNER_TEMP\/antt-p1-gate-\$GITHUB_RUN_ID" --revision "\$GITHUB_SHA"/)
    assert.match(gate, /if: always\(\)[\s\S]*?antt-p1-gate-\$\{\{ github\.run_id \}\}\/\*\.out[\s\S]*?\/\*\.err[\s\S]*?progress\.jsonl[\s\S]*?report\.json/)
    assert.doesNotMatch(proofs, /p1-cases/)
    assert.doesNotMatch(applications, /p1-cases/)
    assert.match(proofs, /if: >-\s+!cancelled\(\)/)
    assert.match(applications, /if: >-\s+!cancelled\(\)/)
    for (const name of ['attest', 'publish']) {
        const release = job(name)
        assert.match(release, /needs: \[[^\]]*p1-cases\]/)
        assert.match(release, /needs\.p1-cases\.result == 'success'/)
    }
})

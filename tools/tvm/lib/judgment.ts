import { CheckFailure } from './consumer.ts'
import { digest, requireEvidence } from './data.ts'

export type Checkers = { checker: string; core: string }
type Verdict = 'checked' | 'rejected' | 'inconclusive' | 'not-run'
export type Judgment = {
    checkerSha256: string | null
    coreCheckerSha256: string | null
    proof: Verdict
    coreRecheck: Verdict
}
export const assumptions = [
    'AnTT kernels and native nat',
    'reviewed std and native mounts',
    'literal binding and trace projection',
    'oracle60-v1 with no host calls'
]

export function judge(
    prepared: { check: (tools: Checkers) => { checkerSha256: string; coreCheckerSha256: string } },
    tools: Checkers
): { judgment: Judgment; message?: string } {
    let checkerSha256 = null,
        coreCheckerSha256 = null
    try {
        checkerSha256 = digest(tools.checker)
        coreCheckerSha256 = digest(tools.core)
        const hashes = prepared.check(tools)
        requireEvidence(
            checkerSha256 === hashes.checkerSha256 && coreCheckerSha256 === hashes.coreCheckerSha256,
            'Checker identity changed'
        )
        return { judgment: { ...hashes, proof: 'checked', coreRecheck: 'checked' } }
    } catch (error) {
        const refused = error instanceof CheckFailure && error.status === 3
        const core = error instanceof CheckFailure && error.phase === 'core'
        const verdict = refused ? 'rejected' : 'inconclusive'
        return {
            judgment: {
                checkerSha256,
                coreCheckerSha256,
                proof: core ? 'inconclusive' : verdict,
                coreRecheck: core ? verdict : 'not-run'
            },
            message: String(error)
        }
    }
}

export function recordedJudgment(saved: Judgment) {
    const { checkerSha256, coreCheckerSha256, proof, coreRecheck } = saved
    requireEvidence(
        (proof === 'checked' && coreRecheck === 'checked' && checkerSha256 && coreCheckerSha256) ||
            (proof === 'rejected' && coreRecheck === 'not-run' && checkerSha256 && coreCheckerSha256) ||
            (proof === 'inconclusive' &&
                (coreRecheck === 'not-run' ||
                    (coreRecheck !== 'checked' && checkerSha256 && coreCheckerSha256))),
        'Impossible proof verdict'
    )
    return { checkerSha256, coreCheckerSha256, proof, coreRecheck }
}

import { requireEvidence } from '../data.ts'
import { profileBundle } from '../profile-bundle.ts'
import { capture } from './capture.ts'
import { assumptions, candidate, prepare } from './gate.ts'
import { contract, environment } from './profile.ts'
import { archived, compare, inspectPair, readPairs } from './references.ts'
import { profile, type Candidate } from './types.ts'
import { request, validateOutcome } from './validate.ts'

export const {
    save: saveGetter,
    replay: replayGetter,
    validProof
} = profileBundle<Candidate>({
    name: 'getter',
    scope: 'EVAA getter',
    profile,
    contract,
    environment,
    assumptions,
    request,
    candidate,
    prepare,
    archived,
    compare,
    readPairs,
    record: (t) => t,
    count: (t) => t.events.filter((e) => typeof e.instruction !== 'string').length,
    terminal(x) {
        validateOutcome(x)
        requireEvidence(x.kind === 'halt', 'Invalid saved getter terminal')
        return x
    },
    capture: (c, sources, fift) => capture([c.input], sources, fift, (_, pair) => inspectPair(c, pair))
})

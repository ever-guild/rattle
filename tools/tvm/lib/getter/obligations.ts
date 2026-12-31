import { hash } from '../data.ts'
import { readback, reject } from './readback.ts'
import { batchRoot } from './witness.ts'
import type { Candidate } from './types.ts'

const statements = {
    'TvmConsumer.GetterEffects.returns': '8a98a66771104ee93f4eb86299b980deac8049e53a678e998ecaaa4c06d59d1d',
    'TvmConsumer.GetterEffects.numeric': 'fad1a1f90345298fd1e4af32a0f0ef67a5492f919a096470416f921817428f83',
    'TvmConsumer.GetterEffects.dispatching':
        '84718205223321546b1450dc85f18e94c3d83ba9a872331dbb11d6eaee095c9f',
    'TvmConsumer.GetterEffects.agrees': '19e8620654b63a49f9c5e060a9f1272056c936825062148d558d79c3aae44707',
    'TvmConsumer.Getters.deterministic': 'a0930cc390d4cda985868b371960c05b434165b0a7fcc8946d61e9a5be352848',
    'TvmConsumer.Getters.instantiate': '0f704c2e8365cb1f44b231a14db6229a02977aa833cbf7cb0863db3fef03491b',
    'tvm.GetterStep.sound': '8b3c7752eb4f28f62b1bc879b84fb723258a9755cf8acea6c0e1aea56c455d80',
    'tvm.GetterStep.complete': '8210de8c3d41132134b5a35936682666672df712a06e34c1b19026c08c83fe62',
    'tvm.GetterStep.unique': '028a78bb1127835f70d51c2bf421031d33f444a9ea7bc22ed05771ec92637def',
    'tvm.GetterState.returns': '247676fe4fd289d47a38cf6951bbe9f5fd1edc22ab7aa582d8da4008688e5548',
    'tvm.GetterRun.compose': '5acef3c3a983489f2b1d47334a57133accbbfe2d39db8262d743f8dbf18fce53',
    'tvm.GetterRun.connected': 'ed6e4ef6c085c00581679309244cdc5b3ef1e89b73b400a8bb796d642de87462',
    'tvm.GetterRun.checked': 'ba0abe36d01adc790b4737ab50218d814ec2c380bcf926f1efe03ee184767ed1',
    'tvm.GetterRun.endpoint': 'fb41837cb81276a6beec1b2089b93c013a4b0a4915fffe8b7c7d090d840ee544',
    'TvmConsumer.Getters.correspondence': '123863a8094750eba0e375e98dcbfd74adda3614b1c32fde8c71ada7aea79cc7',
    'TvmConsumer.Getters.replay': 'db14e2dbd0f73cc8fdf5183dd1e9fcd3a24569684b2eb9284d5682ad524f45ab'
}
const definitions = {
    'TvmConsumer.GetterEffects': '2372502e941b870751ae1b5b5557aabeb1175738ff3e6e83e90184d91cb63ceb',
    'TvmConsumer.Getters': '0b12e07edc6fbcb61dbab4493912e62debad7505504948e4318204a892eb577f',
    'tvm.GetterData': '561dc64da925787e648008eb857a9a2ccb4675144de2aeb79dd18c5c14386214',
    'tvm.GetterDecode': '8e4444b8a3ceb0d77be123f3667d11a847da1325aa6d4ce5700e2506ca1b7d7a',
    'tvm.GetterDictionary': '5ea2d57774319d353761c4f59da0f159de44e135334f101c051a418ffdd1defc',
    'tvm.GetterExec': '5f2025204440ef91ba333be16754189df425215a917adf69c99361e1b80cbfc3',
    'tvm.GetterHeap': '9077ceae94985de61c95fd435e1b066291a892f8c1feb7d67e52ccb366bdff21',
    'tvm.GetterRun': '58e9983d39cf12bbdc8facb5825113c974568465203bd815ff611f489e8dd17e',
    'tvm.GetterStack': 'ff14618f1ec06049fca358a26db682d7329103475b76c90f1088ea7c4454ab1c',
    'tvm.GetterState': '309d144b369595863ba8b3ad1a1e1ee69bdee2b0a1c364e8251488d11677e66c',
    'tvm.GetterStep': '966f727ef5d619719a02324ecbd07bdabb6ba0efb23d2aece1cdda36a7a6bba6',
    'tvm.Values': '121e89b766c3f962e6315e732341675008baa34c1aef5ea94b304d67071cf330'
}
export const roots = [...Object.keys(statements), batchRoot]

// Pin constructor fields, definition bodies and statement types from the
// checked objects. A type-correct weakening of a predicate must fail here.
export function inspect(types: Map<string, string>, output: string, cases: Candidate[]) {
    const groups = new Map<string, Map<string, string>>(),
        values = new Map<string, string>()
    const add = (m: Map<string, string>, key: string, value: string) => {
        if (m.has(key) && m.get(key) !== value) reject('Conflicting core declarations for ' + key)
        m.set(key, value)
    }
    const lines = output.split('\n')
    for (let i = 0; i < lines.length; i++) {
        let decl = lines[i]
        const d =
            /^"TvmConsumer\.Getter((?:Wire\d+|Case\d+|Images)\.(?:images|wire|args|heap|expected|(?:e|s|path)\d+))" = (.+)$/.exec(
                decl
            )
        if (d) add(values, d[1], d[2])
        const match =
            /^(data |record )?"(tvm\.Getter[A-Za-z]+|tvm\.Values|TvmConsumer\.Getter(?:s|Effects))\.([^"]+)" /.exec(
                decl
            )
        if (!match) continue
        const [, kind, module, name] = match
        if (kind) while (lines[i + 1]?.startsWith('  ')) decl += '\n' + lines[++i]
        else if (!decl.startsWith('= ', match[0].length)) continue
        const group = groups.get(module) ?? new Map<string, string>()
        add(group, name, decl)
        groups.set(module, group)
    }
    for (const [name, pin] of Object.entries(statements))
        if (hash(types.get(name) ?? '') !== pin) reject('Wrong theorem type for ' + name)
    if (groups.size !== Object.keys(definitions).length) reject('Different getter definitions')
    for (const [name, pin] of Object.entries(definitions)) {
        const group = groups.get(name)
        if (!group || hash([...group.values()].sort().join('\n') + '\n') !== pin)
            reject('Changed getter semantics in ' + name)
    }
    readback(types.get(batchRoot) ?? '', values, cases)
}

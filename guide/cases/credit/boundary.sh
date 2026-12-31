set -euo pipefail
cd credit
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
const stop = () => { throw Error('Guest trapped') }
const { instance } = await WebAssembly.instantiate(
  readFileSync('.rattle-wasm/program.wasm'), {
    rattle: { abort: stop, trap: stop, remainder: (a, b) => a % b },
    ffi: { 'app::limit': id => id === 7n ? 100n : 0n }
  })
for (const amount of [40n, 41n]) {
  const next = instance.exports.credit(7n, 60n, amount)
  console.log(String(amount), '->', String(next))
}
JS

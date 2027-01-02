#!/usr/bin/env bash
# Run both SDK builds against the AVM 1.2 stand without contacting Shellnet.
set -euo pipefail
cd "$(dirname "$0")"
work=${1:?Pass an absolute path for the runs}
stand=${2:?Pass the AVM 1.2 router path}
[[ $work == /* && $stand == /* ]]
mkdir -- "$work"
bash avm-probe.sh "$work/current" --avm-1-2
bash avm-probe.sh "$work/boundaries" --avm-1-2 --boundaries
export AVM_GUEST_BUILDER="${AVM_GUEST_BUILDER_077:-}"
published(){
  local name=$1 digest=$2
  shift 2
  bash avm-probe.sh "$work/$name" --avm-1-2 --published "$@"
  python3 -B avm_probe.py --plan "$name.json" --wasm "$work/$name/contract.wasm" > "$work/$name/payments.json"
  printf '%s  %s\n' "$digest" "$work/$name/payments.json" | sha256sum --check
}
published shellnet-avm12 d9563252c1942433f42fc19cbe3023a8e457d1b0e41c69e18c14c5d35d65999c
published shellnet-thresholds aab71786eb932691f4de69167f0401d9dd77d133d7ebb439b3e799bc05fc2f4e --thresholds
python3 -B probe_meter_test.py "$work/current" "$work/shellnet-thresholds" "$stand"
for plan in shellnet-avm12 shellnet-thresholds; do
  python3 -B probe_compare.py --sdk-run "$work/$plan" --stand "$stand" --plan "$plan.json" \
    > "$work/$plan/split-model.json"
done

#!/usr/bin/env bash
# Local-only SHELL reserve and callback probe.
set -euo pipefail
out_path=${1:?Usage: avm-probe.sh OUT [--boundaries] [--avm-1-2 [--published [--thresholds]]]}
shift
boundaries=no
thresholds=no
version=1.1
guest=current
funding=2000000
for option in "$@"; do
  case $option in
    --thresholds) thresholds=yes ;;
    --published) guest=published ;;
    --boundaries) boundaries=yes ;;
    --avm-1-2) version=1.2; funding=2000000000000000 ;;
    *) echo "Unknown option $option" >&2; exit 2 ;;
  esac
done
if [[ $thresholds == yes && $guest != published ]]; then
  echo 'Use --thresholds with --published' >&2
  exit 2
fi
if [[ $guest == published && ( $version != 1.2 || $boundaries == yes ) ]]; then
  echo 'Use --published with --avm-1-2 and no --boundaries' >&2
  exit 2
fi
# shellcheck source=avm-start.bash
source "$(dirname "$0")/avm-start.bash" "$out_path" probe "$version" "$guest"
# shellcheck source=avm-peers.bash
source "$here/avm-peers.bash"
stand inspect --account "$addr" > prior-sender.json
stand inspect --account "$local_peer" > prior-local.json
stand inspect --account "$remote" > prior-remote.json
stand inspect > initial-journal.json
for destination in same cross; do
  if [[ $destination == same ]]; then peer=$local_peer; else peer=$remote; fi
  for mode in 1 2 3 4; do
    reserve=8
    if [[ $boundaries == yes ]]; then
      reserve=$((mode == 1 ? 0 : mode == 2 ? 1 : mode == 3 ? 1031 : 1032))
      if [[ $destination == cross && $mode == 1 ]]; then reserve=1; fi
    fi
    reserve=$((reserve * fee_unit))
    if [[ $thresholds == yes ]]; then
      limits=(24433999 1752999 24434000 23639999)
      reserve=${limits[mode-1]}
    fi
    payment=$(python3 - "$mode" "$peer" "$reserve" <<'PY'
import json
import sys
body = bytes([int(sys.argv[1])]) + bytes.fromhex(sys.argv[2].replace(":", ""))
body += (5).to_bytes(16, "little") + int(sys.argv[3]).to_bytes(16, "little")
print(json.dumps("0x" + body.hex()))
PY
)
    AVM_COMBINED_EXECUTION_PATH="$PWD/$destination-$mode.tsv" AVM_MEMORY_REPORT="$PWD/$destination-$mode-memory.jsonl" \
      stand call --address "$addr" --method route.pay --args-json "$payment" --identity developer \
      --extra-currencies '' --fuel-fee-shells "$external_fee" --block-time 1800000000 --created-at 1800000000 \
      --expire-at 1800003600 > "$destination-$mode-call.json"
    stand inspect --account "$addr" > "$destination-$mode-sender.json"
    stand inspect --account "$peer" > "$destination-$mode-peer.json"
    stand inspect > "$destination-$mode-journal.json"
    stand replay > "$destination-$mode-replay.json"
  done
done
cp ./*.json ./*.tsv ./*.jsonl "$art"/contract.* "$art/../avm-build-provenance.txt" "$out/"
python3 -B "$here/probe_stand.py" "$out" "$@" > "$out/settlement.json"
echo "Verified eight same-DApp and cross-DApp payments"

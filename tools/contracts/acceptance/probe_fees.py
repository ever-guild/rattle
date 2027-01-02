"""Compare AVM 1.2 stand meters with isolated Shellnet economics records."""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

from avm_probe import AVM12, AVM12_LIMITS, UNIT, check_published, payments, require, schedule
from partition_candidates import audit
from probe_stand import check


def assertions(root, pin):
    # Read each file once. Bind these bytes to the same index as the driver audit.
    index = (root / "index.json").read_bytes()
    require(sha256(index).hexdigest() == pin, "History index differs")
    entry, = (f for f in json.loads(index)["files"] if f["path"] == "history.json")
    raw = (root / "history.json").read_bytes()
    require(sha256(raw).hexdigest() == entry["sha256"], "Block assertions differ")
    return json.loads(raw)["blockAssertions"]


def compare(plan, cases, findings, blocks):
    require(plan["schema"] in (AVM12, AVM12_LIMITS), "Expected an AVM 1.2 trial")
    checked = findings["payments"]["checked"]
    incoming = defaultdict(list)
    for block in blocks:
        for msg in block["incoming"]:
            incoming[msg["messageId"]].append((block, msg))
    paid = {k: v["lastPaid"] for k, v in plan["actors"].items()}
    output = []
    records = 0
    for case, call, row, (peer, mode, reserve) in zip(
            cases, plan["calls"], checked, schedule(plan["schema"]), strict=True):
        link = findings["links"]["calls"][row["call"]]
        require(row["result"] == "matched" and row["messageId"] == call["messageId"] == link["messageId"],
                "Expected the audited payment in trial order")
        ids = [call["originId"], call["messageId"], link["callback"]["messageId"]]
        expected = defaultdict(list)
        selected = {}
        for role, key, time in zip(("sender", peer, "sender"), ids, call["times"], strict=True):
            (block, msg), = incoming[key]
            address = plan["actors"][role]["address"]
            require(msg["destination"] == address, "Unexpected delivery address")
            group = (block["blockId"], address)
            selected[group] = block
            rent = (time - paid[role]) * 107
            require(rent >= 0, "Rent time went backwards")
            paid[role] = time
            if rent:
                expected[group].append((4, rent, 0, rent))
            if key == ids[0]:
                route = UNIT * (1 + int(peer == "remote"))
                expected[group].extend([(1, UNIT + reserve, 0, UNIT), (2, route, 0, route),
                                        (3, UNIT, 0, UNIT)])
            elif key == ids[1]:
                burn = int(case["deliveryCharge"])
                credit = reserve - burn
                if case["paymentStatus"] != 0 and credit:
                    expected[group].append((9, 0, credit, 0))
                    credit = 0
                if credit or burn:
                    expected[group].append((1, 0, credit, burn))
        require(len(selected) == (2 if peer == "local" else 3), "Unexpected payment grouping")
        for group, block in selected.items():
            address = group[1]
            deliveries = [m["messageId"] for m in block["incoming"] if m["destination"] == address]
            require(set(deliveries) <= set(ids), "Another delivery shares the account update")
            rows = [(r["reason"], int(r["debitAmount"]), int(r["creditAmount"]), int(r["burnAmount"]))
                    for r in block["economicsRecords"]
                    if r["currencyId"] == 2 and r["dappId"] + ":" + r["accountId"] == address]
            records += len(rows)
            require(sorted(rows) == sorted(expected[group]), f"{case['case']}: SHELL records differ")
        output.append(dict(messageId=ids[1], deliveryBurn=case["deliveryCharge"]))
    return dict(checked=output, records=records, settlement="unknown", activePartitions="unknown")


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    for key in ("sdk-run", "plan", "evidence"):
        parser.add_argument("--" + key, type=Path, required=True)
    parser.add_argument("--index-sha256", required=True)
    args = parser.parse_args()
    plan = json.loads(args.plan.read_bytes())
    thresholds = plan["schema"] == AVM12_LIMITS
    result = check(args.sdk_run, avm12=True, thresholds=thresholds)
    check_published(args.sdk_run, result, thresholds=thresholds)
    request = payments(plan, (args.sdk_run / "contract.wasm").read_bytes())
    digest = sha256((json.dumps(request, indent=2) + "\n").encode()).hexdigest()
    report = audit(args.evidence, args.index_sha256)
    require(report["parser"]["sdk"] == "0.8.0", "Use the AVM 1.2 reader")
    findings = report["findings"]
    require(findings["payments"]["expectationsSha256"] == digest, "Trial differs from audited payments")
    blocks = assertions(args.evidence, args.index_sha256)
    print(json.dumps(compare(plan, result["cases"], findings, blocks), indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, TypeError, IndexError, ValueError, subprocess.TimeoutExpired) as error:
        sys.exit(f"probe_fees: {error}")

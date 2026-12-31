#!/usr/bin/env python3
"""Collect public probe blocks and check a submitted trial. This phase only reads Shellnet."""
import argparse
import contextlib
import copy
import json
import os
from pathlib import Path
import subprocess
import sys

from avm_payments import capture, digest, exercise, history_args, run
from avm_probe import AVM12, AVM12_LIMITS, check_restored, payments, require

BM = "https://shellnet.ackinacki.org"


def read(path):
    return json.loads(path.read_bytes())


def block_times(snapshots):
    times = {}
    for folder in snapshots:
        for path in sorted((folder / "rpc").glob("*.response.json")):
            for edge in read(path)["data"]["blockchain"]["blocks"]["edges"]:
                node = edge["node"]
                key, stamp = node["block_id"], node["gen_utime"]
                require(type(stamp) is int and times.setdefault(key, stamp) == stamp,
                        f"Conflicting generation times for {key}")
    require(times, "No captured block times")
    return times


def derive(plan, history, snapshots, *, published=False):
    """Bind each request, delivery and callback to its observed block and time."""
    doc = copy.deepcopy(plan)
    blocks = read(history / "history.json")["blockAssertions"]
    times = block_times(snapshots)
    sender = doc["actors"]["sender"]["address"]

    def delivery(key, address, kind):
        found = [block for block in blocks for m in block["incoming"]
                 if m["messageId"] == key and m["kind"] == kind and m["destination"] == address]
        require(len(found) == 1, f"Expected one delivery of {key}")
        return found[0]

    def emitted(block, source, destination, cause=None):
        keys = [m["messageId"] for m in block["queueInternal"]
                if m["source"] == source and m["destination"] == destination
                and m["location"] in ("produced", "same-block") and not m["deploy"]
                and not m["vmCredit"] and (m["callback"] or {}).get("cause") == cause]
        require(len(keys) == 1, f"Expected one emission in {block['blockId']}")
        return keys[0]

    for call in doc["calls"]:
        target = doc["actors"][call["peer"]]["address"]
        origin = delivery(call["originId"], sender, "external")
        request = emitted(origin, sender, target)
        receive = delivery(request, target, "internal")
        callback = delivery(emitted(receive, target, sender, request), sender, "internal")
        ids = [block["blockId"] for block in (origin, receive, callback)]
        call.update(messageId=request, times=[times[key] for key in ids])
        if doc["schema"] != "wc/avm-limits/1":
            call["blockIds"] = ids
    if published:
        require(plan == doc, "Published request IDs or delivery times differ")
    return doc


def collect(trial, out, plan, page_size=256):
    # Overlap the last second of each page. Several blocks can share it.
    start = read(trial / "mint-sender.json")["nonce"] // 1000 - 5
    before = max(r["storage_last_paid"] for r in read(trial / "pay-remote-4-reads.json")) + 1
    return collect_blocks(out, plan, start, before, page_size)


def collect_blocks(out, plan, start, before, page_size=256, *, expected=None):
    require(1 <= page_size <= 256, "Expected 1 to 256 blocks per page")
    inputs = []
    seen = {}
    for i in range(16):
        count = page_size
        name = f"capture-{i}"
        if expected is not None:
            # Include the overlapping second in the remaining count.
            count = min(count, sum(stamp < before for stamp in expected.values()))
            name = "payments-only" if not i else f"payments-only-{i}"
        path = out / name
        inputs.append(capture(path, plan, BM, before, count))
        page = block_times([path])
        oldest = min(page.values())
        if expected is not None:
            seen.update(page)
            require(page.items() <= expected.items() and (oldest > start or seen == expected),
                    "Payment window differs from the original capture")
        if oldest <= start:
            return inputs
        require(oldest + 1 < before, "Block pagination made no progress")
        before = oldest + 1
    raise ValueError("Trial exceeds the 16-capture limit")


def compare_reads(trial, plan, predicted):
    # Latest provider reads cross-check endpoint values. They are separate
    # observations, never a proof of a shared block or intermediate balance.
    prior = read(trial / "initial.json")
    for call, expected in zip(plan["calls"], predicted["calls"], strict=True):
        peer = call["peer"]
        fresh = read(trial / f"pay-{peer}-{call['mode']}-reads.json")
        changes = expected["changes"]
        for role, row, phase in zip(("sender", peer), fresh, ("sender", "receiver"), strict=True):
            first = changes[phase]
            last = (changes["callback"] or first) if role == "sender" else first
            for account, image, key, balances in [(prior[role], first, "oldHash", "previousBalances"),
                                                   (row, last, "newHash", "nextBalances")]:
                require(account["code_hash"] == plan["codeHash"]
                        and account["account_hash"] == image[key]
                        and account["balances"] == {"2": image[balances][0]["amount"]},
                        f"{role} read differs for {expected['messageId']}")
            prior[role] = row


def check_bases(trial, out, plan, inputs, minters, predicted, page_size=256):
    """Repeat the eight payments without the deployment blocks."""
    from inspect_balances import main as verify_balances

    start = plan["calls"][0]["times"][0]
    end = plan["calls"][-1]["times"][-1] + 1
    selected = {block: t for block, t in block_times([path for path, _ in inputs]).items()
                if start <= t < end}
    require(0 < len(selected) <= 256, "Expected a payment window of at most 256 blocks")
    pages = collect_blocks(out, plan, start, end, page_size, expected=selected)
    path, sha = pages[0]
    bases = []
    for role in ("sender", "local", "remote"):
        folder = trial / f"base-{role}"
        index = read(folder.with_suffix(".json"))["indexSha256"]
        require(index == digest(folder / "index.json"), f"Changed {role} base index")
        bases.extend(["--base", folder, index])

    args = ["inspect", "avm", "--account", plan["actors"]["sender"]["address"],
            "--snapshot", path, "--index-sha256", sha, "--system-minters", minters, "--reconcile"]
    for peer, pin in pages[1:]:
        args.extend(["--peer", peer, pin])
    bundle = out / "restored"
    report = run([*args, *bases, "--out", bundle], out / "restored.json", 5)
    replay = run(["audit", "avm-history", "--evidence", bundle, "--index-sha256", report["indexSha256"]],
                 out / "restored.audit.json", 5)
    require(replay == dict(report, operation="audit") and report["settlement"] == "unknown",
            "Restored report changed on replay")
    require(report["coverage"]["baseIndexes"] == bases[2::3], "Wrong opening captures")
    calls = report["graph"]["calls"]
    require(sorted(c["messageId"] for c in calls) == sorted(c["messageId"] for c in plan["calls"])
            and all(c["callback"]["bothDelivered"] for c in calls), "Missing payment or callback")
    check_restored(plan, predicted, report)
    with contextlib.redirect_stdout(sys.stderr):
        verify_balances(bundle)

    short = run([*history_args(pages, minters), *bases, "--expect-payments", out / "payments.json",
                 "--out", out / "short"], out / "short.json")
    short_audit = run(["audit", "avm-history", "--evidence", out / "short",
                       "--index-sha256", short["indexSha256"]], out / "short.audit.json")
    require(short_audit == dict(short, operation="audit"), "Short payment replay differs")
    full = read(out / "match/bundle/report.json")
    for result in (full, short):
        findings = result["findings"]
        require(findings["payments"]["matchedPrefix"] == 8 and result["settlement"] == "unknown",
                "Expected eight payment matches with settlement still open")
        for item in findings["payments"]["checked"]:
            linked = findings["links"]["calls"][item["call"]]
            require(linked["messageId"] == item["messageId"], "Wrong call index")
    # Call and balance indexes are local to each window.
    def changes(result):
        return [(item["messageId"], item["changes"]) for item in result["findings"]["payments"]["checked"]]

    require(changes(short) == changes(full), "Payment changes differ after restoring balances")
    return {"blocks": len(selected), "inspection": report["indexSha256"], "history": short["indexSha256"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--trial", required=True, type=Path)
    parser.add_argument("--wasm", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--check-bases", action="store_true",
                        help="Replay a short payment window using --capture-bases snapshots")
    parser.add_argument("--page-size", type=int, default=256, help="Blocks per request (1 to 256)")
    args = parser.parse_args()
    os.umask(0o077)
    minters = Path(os.environ["SDK_SOURCE"]) / "host/verification-tests/fixtures/shellnet/system-minters.txt"
    trial = read(args.trial / "trial.json")
    require(trial["schema"] in (AVM12, AVM12_LIMITS, "wc/avm-probe/1", "wc/avm-probe/2") and trial["network"] == "shellnet"
            and len(trial["calls"]) == 8, "Expected a complete Shellnet trial")
    out = args.out
    out.mkdir(parents=True)
    inputs = collect(args.trial, out, trial, args.page_size)
    history = out / "window"
    run([*history_args(inputs, minters), "--out", history], out / "window.json")
    plan = derive(trial, history, [path for path, _ in inputs])
    (out / "plan.json").write_text(json.dumps(plan, indent=2) + "\n")
    predicted = payments(plan, args.wasm.read_bytes())
    request = out / "payments.json"
    request.write_text(json.dumps(predicted, indent=2) + "\n")
    summary = exercise(out, request, inputs, minters)
    compare_reads(args.trial, plan, predicted)
    if args.check_bases:
        summary["openingReplay"] = check_bases(args.trial, out, plan, inputs, minters, predicted, args.page_size)
    print(json.dumps(summary))


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, TypeError, ValueError, subprocess.TimeoutExpired) as error:
        sys.exit(f"probe_window: {error}")

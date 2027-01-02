#!/usr/bin/env python3
"""Replay the SDK probe on the local router and optionally check audited Shellnet observations."""
import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from blake3 import blake3
from avm_probe import AVM12, AVM12_LIMITS, INITIAL_COST, UNIT, account_bytes, check_published, payments, require, schedule
from partition_candidates import audit, candidates
from probe_stand import check, frame, read, replacement, trace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "adapters/acki/stand"))
from check import check_execution, check_images, check_view_change


def capture(root, cases):
    journal = read(root, "initial-journal")
    meta = {a["address"]: a for a in journal["accounts"]}
    actors = {}
    for name in ("sender", "local", "remote"):
        snap = read(root, "prior-" + name)
        row = meta[snap["address"]]
        actors[snap["address"].replace(":", "")] = dict(
            balances={k: int(v) for k, v in snap["balances"].items()}, state=snap["raw_state"],
            transaction_lt=row["transaction_lt"], last_paid=row["storage_last_paid"])
    return dict(time=1800000000, height=journal["height"], last_nonce=2,
                lt=max(a["transaction_lt"] for a in meta.values()), accounts=actors,
                selection=read(root, "prior-sender")["selected_code_id"],
                external=[frame(trace(root, c["case"])[0])[2].hex() for c in cases])


def check_split(call, paid):
    """Use the SDK's paid control for the same mode, amount and reserve."""
    split = call["split"]
    check_view_change(call, split)
    require(split["fixed"] == call["fixed"] and split["sender_rent"] == call["sender_rent"]
            and split["storage"] == call["storage"], "Split changed fixed fees or rent")
    local = call["settlement"]
    reserve = local["reserve"]
    status = paid["paymentStatus"]
    charge = int(paid["deliveryCharge"])
    admitted = reserve >= INITIAL_COST
    guests = split["guests"]
    require(len(guests) == 2 + int(admitted) and guests[0] == call["guests"][0],
            "Wrong split admission or origin")
    if admitted:
        receiver = guests[1]
        budget = reserve * 1_000_000 // UNIT
        require(receiver == dict(call["guests"][1], fuel_budget=budget)
                and charge == min(reserve, (receiver["fuel_used"] + receiver["pages"] * 1753) * 1000),
                "Split execution or meter differs")
    else:
        require(status == 56 and charge == 0, "Expected rejection before Wasm")
    refund = int(paid["refundShells"])
    beneficiary = local["sender" if status else "receiver"]
    require(refund == (reserve + 5 - charge if status else 0)
            and split["settlement"] == dict(local, free=False, status=status, beneficiary=beneficiary,
                                            charged=charge, unused=reserve - charge,
                                            returned={"2": refund} if refund else {}),
            "Wrong split reserve or refund")

    # Retain the original cause and endpoints. Only the result and refund may change.
    wire = bytearray.fromhex(call["callback"]["wire"])[:276]
    wire[2:4] = int(bool(refund)).to_bytes(2, "little")
    wire[272:276] = status.to_bytes(4, "little")
    if refund:
        wire += (2).to_bytes(4, "little") + refund.to_bytes(16, "little")
    callback = guests[-1]
    raw, middle, message = frame(callback)
    queued = call["enqueue"]["sender"]
    expected_balance = queued["balances"]["2"] + refund
    control = frame(call["guests"][-1])[0]
    require(raw[:266] == control[:266]
            and middle.hex() == queued["state"] and raw[260:266] == bytes.fromhex("010002000000")
            and int.from_bytes(raw[266:282], "little") == expected_balance,
            "Split callback opened the wrong sender image")
    require(message == wire and callback["message_id"] == blake3(wire).hexdigest()
            and split["callback"] == dict(wire=wire.hex(), message_id=callback["message_id"])
            and callback["status"] == paid["handlerStatus"] and callback["fuel_budget"] == 1_000_000,
            "Split callback changed the cause, refund or handler status")

    accounts = deepcopy(call["accounts"])
    sender, peer = (accounts[local[role]] for role in ("sender", "receiver"))
    sender["balances"]["2"] = expected_balance
    peer["balances"]["2"] -= 0 if local["status"] else reserve + 5
    if status:
        peer["state"] = frame(call["guests"][1])[1].hex()
    else:
        peer["balances"]["2"] += reserve + 5 - charge
    if not callback["status"]:
        state = bytearray.fromhex(sender["state"])
        state[36:40] = status.to_bytes(4, "little")
        sender["state"] = state.hex()
        require(bytes.fromhex(callback["output"]) == replacement(state) + bytes(16),
                "Split handler wrote a different status")
    else:
        require(callback["output"] == call["guests"][2]["output"], "Split handler failure differs")
    require(split["accounts"] == accounts, "Wrong split balance or state")
    selection = frame(call["guests"][0])[0][220:252]
    images = {}
    for address, account in accounts.items():
        data = account_bytes(selection, account["balances"]["2"], bytes.fromhex(account["state"]))
        images[address] = {"account_hash": blake3(data).hexdigest(), "bytes": len(data)}
    require(split["images"] == images, "Wrong split account image")
    return {"modelSplitCharge": charge, "modelSplitStatus": status,
            "modelReceiverRan": admitted, "modelRefund": refund}


def replay(root, stand, cases):
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / "case.json"
        path.write_text(json.dumps(capture(root, cases)))
        result = subprocess.check_output([stand, root / "contract.wasm", path, "probe"], timeout=90)
        model = json.loads(result)
    require(model["canonical"] is False and model["mode"] == "probe", "Unexpected model scope")
    return model["calls"]


def compare(root, stand, plan, history=None):
    avm12 = plan["schema"] in (AVM12, AVM12_LIMITS)
    thresholds = plan["schema"] == AVM12_LIMITS
    sdk = check(root, boundaries=plan["schema"] == "wc/avm-probe/2", avm12=avm12, thresholds=thresholds)
    if avm12:
        check_published(root, sdk, thresholds=thresholds)
    cases = sdk["cases"]
    wasm = root / "contract.wasm"
    expected = payments(plan, wasm.read_bytes())
    raw = json.dumps(expected, indent=2) + "\n"
    if history is not None:
        observed = history["findings"]["payments"]
        require(observed["expectationsSha256"] == hashlib.sha256(raw.encode()).hexdigest()
                and observed["matchedPrefix"] == len(cases)
                and all(c["result"] == "matched" for c in observed["checked"]),
                "Audited observations differ from the selected public trial")
    calls = replay(root, stand, cases)
    verified = []
    for i, (case, call, want, args) in enumerate(zip(
            cases, calls, expected["calls"], schedule(plan["schema"]), strict=True)):
        name = case["case"]
        peer, _, reserve = args
        charged = int(case["deliveryCharge"]) if avm12 else int(peer == "remote")
        journal = read(root, name + "-journal")
        memory = json.loads(
            (root / f"{name}-memory.jsonl").read_bytes())["runs"]
        receipts = journal["receipts"][-3:]
        require(call["enqueue"]["message_id"] == receipts[1]["message_id"],
                f"{name}: receiver receipt differs")
        admitted = not (avm12 and peer == "remote" and reserve < INITIAL_COST)
        if not admitted:
            del receipts[1]
        check_execution(trace(root, name), memory, call["guests"], receipts, name)
        check_images(call, journal, [read(root, name + suffix) for suffix in ("-sender", "-peer")], name)
        settled = call["settlement"]
        refund = want["callback"]["value"]
        returned = int(refund[0]["amount"]) if refund else 0
        beneficiary = settled["sender" if settled["status"] else "receiver"]
        require(settled["beneficiary"] == beneficiary and settled["charged"] == charged
                and settled["unused"] == reserve - charged
                and settled["free"] == (peer == "local") and settled["reserve"] == reserve
                and settled["status"] == case["paymentStatus"] == want["callback"]["remoteStatus"]
                and settled["callback_status"] == case["handlerStatus"]
                and settled["returned"] == ({"2": returned} if returned else {})
                and int(case["refundShells"]) == returned,
                f"{name}: settlement differs")
        if history is not None:
            row = observed["checked"][i]
            require(row["messageId"] == want["messageId"] and row["changes"] == want["changes"],
                    f"{name}: observed account change differs")
        verified.append({"case": name, "reserve": reserve, "remoteStatus": settled["status"],
                         "refund": returned, "sdkHandlerStatus": case["handlerStatus"],
                         "sdkReceiverFuel": call["guests"][1]["fuel_used"] if admitted else None})
        if avm12 and peer == "local":
            verified[-1].update(check_split(call, cases[i + 4]))
    return {"schema": "wc/avm-probe-comparison/1", "cases": verified,
            "guestExecutions": sum(len(call["guests"]) for call in calls),
            "provider": candidates(history) if history is not None else None,
            "networkHandlerStatus": "unknown", "networkFuel": "unknown", "targetSplit": "unobserved"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--sdk-run", type=Path, required=True)
    parser.add_argument("--stand", type=Path, required=True)
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--evidence", type=Path)
    parser.add_argument("--index-sha256")
    args = parser.parse_args()
    if bool(args.evidence) != bool(args.index_sha256):
        parser.error("Pass --evidence and --index-sha256 together")
    try:
        history = audit(args.evidence, args.index_sha256) if args.evidence else None
        print(json.dumps(compare(args.sdk_run, args.stand, json.loads(args.plan.read_bytes()), history), indent=2))
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"probe_compare: {error}")

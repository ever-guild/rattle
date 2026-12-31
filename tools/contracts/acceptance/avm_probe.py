#!/usr/bin/env python3
"""Predict the eight serial SHELL payments from the probe's public starting state."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import sys

from blake3 import blake3


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(value):
    require(isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value), "Expected a hex ID")
    return bytes.fromhex(value)


def shells(n):
    return [{"currencyId": 2, "amount": str(n)}]


AVM12 = "wc/avm-probe-1.2/1"
AVM12_LIMITS = "wc/avm-probe-1.2/2"
UNIT = 1_000_000_000
THRESHOLDS = (24_433_999, 1_752_999, 24_434_000, 23_639_999)
INITIAL_COST = 1_753_000


# SDK 0.8.0, published guest, success and refusal. Two final pages in both cases.
def delivery_charge(peer, mode):
    fuel = 20_928 if mode in (1, 3) else 20_134
    return (fuel + 2 * 1753) * 1000 if peer == "remote" else 0


def check_published(root, result, *, thresholds=False):
    require(result.get("avmVersion") == "1.2" and "boundaryReserves" not in result
            and result.get("thresholds", False) is thresholds,
            "Expected the AVM 1.2 payment schedule")
    published = json.loads(Path(__file__).with_name("shellnet-probe.json").read_bytes())
    for name, expected in {
        "contract.wasm": published["codeHash"],
        "contract.acab": "4b658e1acb988b2a1cc1045ed718903cf6826e25a9ac91905f28b6d5715b786d",
        "contract.descriptor": "e7e727bec5c76a1486599cbaf043788442998c6265ad5f7ef99f3ddcff17937f",
    }.items():
        require(blake3((root / name).read_bytes()).hexdigest() == expected, f"Unexpected {name}")
    schema = AVM12_LIMITS if thresholds else AVM12
    for case, (peer, mode, reserve) in zip(result["cases"], schedule(schema), strict=True):
        charge = delivery_charge(peer, mode)
        if thresholds:
            admitted = peer == "local" or reserve >= INITIAL_COST
            guest_status = 1601 if mode in (2, 4) else 0
            status = (56, 56, 0, 1601)[mode - 1] if peer == "remote" else guest_status
            require(case["guestStatus"] == (guest_status if admitted else None)
                    and case["paymentStatus"] == status,
                    f"Published delivery status differs for {case['case']}")
            fuel = 20_928 if mode in (1, 3) else 20_134
            require(case["deliveryMeter"] == ([fuel, 1, 2] if admitted else None),
                    f"Published meter differs for {case['case']}")
            charge = min(reserve, charge) if reserve >= INITIAL_COST else 0
        require(case["deliveryCharge"] == str(charge),
                f"Published probe charge differs for {case['case']}")


def schedule(schema):
    reserves = {
        AVM12_LIMITS: {"local": THRESHOLDS, "remote": THRESHOLDS},
        AVM12: {"local": (8 * UNIT,) * 4, "remote": (8 * UNIT,) * 4},
        "wc/avm-probe/1": {"local": (8, 8, 8, 8), "remote": (8, 8, 8, 8)},
        "wc/avm-probe/2": {"local": (0, 1, 1031, 1032), "remote": (1, 1, 1031, 1032)},
    }
    require(schema in reserves, "Expected a supported Shellnet probe schema")
    return [(peer, mode, reserve) for peer in ("local", "remote")
            for mode, reserve in enumerate(reserves[schema][peer], 1)]


class Account:
    def __init__(self, actor, selection):
        self.address = actor["address"]
        self.dapp, self.account = map(digest, self.address.split(":"))
        self.code = selection
        self.state = bytearray(digest(actor["ownerId"]) + bytes(16))
        self.balance = int(actor["balance"])
        self.paid = actor["lastPaid"]
        require(str(self.balance) == actor["balance"] and type(self.paid) is int and self.paid >= 0,
                "Invalid opening balance or rent timestamp")

    def book(self, time, delta):
        # The probe keeps a 48-byte state and a single nonzero currency.
        require(type(time) is int and time >= self.paid, "Rent time went backwards")
        self.balance += delta - (time - self.paid) * 107
        self.paid = time
        require(0 < self.balance < 2**128, "Expected a funded account")

    def image(self):
        raw = account_bytes(self.code, self.balance, self.state)
        return blake3(raw).hexdigest(), shells(self.balance)


def account_bytes(code, balance, state):
    """Encode the probe's active account with a single ECC 2 balance."""
    return (b"\x00" + code + struct.pack("<HI", 1, 2)
            + balance.to_bytes(16, "little") + struct.pack("<I", len(state)) + state)


def change(before, after):
    return {"oldHash": before[0], "newHash": after[0],
            "previousBalances": before[1], "nextBalances": after[1]}


def predict(call, sender, peer, reserve=8, *, fee_unit=1, required_charge=None):
    send, delivery, reply = call["times"]
    require(all(type(t) is int for t in (send, delivery, reply)) and send <= delivery <= reply,
            "Expected send, delivery and callback times in order")
    cross = sender.dapp != peer.dapp
    if not cross:
        require(send == reply, "Expected one block for this same-DApp case")
        if "blockIds" in call:
            ids = call["blockIds"]
            require(isinstance(ids, list) and len(ids) == 3 and len({digest(i) for i in ids}) == 1,
                    "Same-DApp payment spans blocks, check the saved route before pricing it")
    mode = call["mode"]
    status = 1601 if mode in (2, 4) else 0
    # Hypothesis for this guest and these two routes. The reader measures no FUEL.
    require(fee_unit in (1, 1_000_000_000), "Unknown AVM fee unit")
    external = 1000 if fee_unit == 1 else fee_unit
    if required_charge is None:
        require(fee_unit == 1, "AVM 1.2 needs a measured charge")
        required_charge = int(cross)
    if cross and fee_unit == UNIT and reserve < INITIAL_COST:
        required_charge = 0
        status = 56
    else:
        require(0 < required_charge if cross else required_charge == 0, "Invalid route charge")
        if cross and not status and reserve < required_charge:
            status = 56
    amount, required = 5, min(reserve, required_charge)
    credit = amount + reserve - required
    start, target = sender.image(), peer.image()
    # External reserve, flat fee, callback fee, cross-DApp fee and outgoing funds.
    sender.book(send, -(external + (2 + int(cross)) * fee_unit + amount + reserve))
    sender.state[32] = mode
    sender.state[33] += 1
    sent = sender.image()
    peer.book(delivery, 0 if status else credit)
    if not status:
        peer.state[34] += 1
    sender.book(reply, credit if status else 0)
    if mode in (1, 2):
        sender.state[35] += 1
        struct.pack_into("<I", sender.state, 36, status)
    end = sender.image()
    return {
        "messageId": call["messageId"], "source": sender.address, "destination": peer.address,
        "method": "1", "bodySha256": hashlib.sha256(bytes([mode])).hexdigest(),
        "value": shells(amount), "reserveShells": str(reserve),
        "callback": {"method": "2", "remoteStatus": status,
                     "bodySha256": hashlib.sha256(b"").hexdigest(),
                     "value": shells(credit) if status else [], "reserveShells": str(fee_unit)},
        "changes": {"originId": call["originId"], "sender": change(start, sent if cross else end),
                    "receiver": change(target, peer.image()),
                    "callback": change(sent, end) if cross else None},
    }


def payments(plan, wasm):
    schema = plan["schema"]
    require(schema in (AVM12_LIMITS, AVM12, "wc/avm-probe/1", "wc/avm-probe/2") and plan["network"] == "shellnet"
            and plan["genesis"] == "shellnet-avm-" + "22" * 32, "Expected the Shellnet probe")
    require(blake3(wasm).hexdigest() == plan["codeHash"], "Probe Wasm differs from the deployment")
    avm12 = schema in (AVM12, AVM12_LIMITS)
    if avm12:
        published = json.loads(Path(__file__).with_name("shellnet-probe.json").read_bytes())
        require(all(plan[k] == published[k] for k in ("codeHash", "selectedCodeId")),
                "AVM 1.2 charges apply only to the published probe")
    code = digest(plan["selectedCodeId"])
    actors = {k: Account(v, code) for k, v in plan["actors"].items()}
    a, b, c = (actors[k] for k in ("sender", "local", "remote"))
    require(a.dapp == b.dapp != c.dapp and a.account != b.account == c.account,
            "Expected one peer account ID in two DApps")
    expected = []
    ids = set()
    for call, (peer, mode, reserve) in zip(plan["calls"], schedule(schema), strict=True):
        require(call["peer"] == peer and type(call["mode"]) is int and call["mode"] == mode,
                "Expected modes 1 through 4 in each DApp")
        for key in ("originId", "messageId"):
            value = digest(call[key])
            require(value not in ids, "Repeated message ID")
            ids.add(value)
        fees = dict(fee_unit=UNIT, required_charge=delivery_charge(peer, mode)) if avm12 else {}
        expected.append(predict(call, a, actors[peer], reserve, **fees))
    return {"schema": "wc/avm-payments/1", "network": plan["network"],
            "genesis": plan["genesis"], "calls": expected}


def check_restored(plan, predicted, report):
    # The threshold trial has one more refusal than the ordinary schedule.
    # Bind every unresolved transfer to its predicted receiver and delivery block.
    expected = []
    for call, payment in zip(plan["calls"], predicted["calls"], strict=True):
        require(call["messageId"] == payment["messageId"], "Payment order differs")
        if payment["callback"]["remoteStatus"] != 0:
            expected.append((call["blockIds"][1], payment["destination"]))
    require(len(expected) == (5 if plan["schema"] == AVM12_LIMITS else 4),
            "Wrong refusal count for this schedule")
    totals = report["economics"]["reconciliation"]
    observed = [(gap["block"], gap["account"]) for gap in report["gaps"]
                if gap["code"] == "UNRESOLVED_INCOMING_VALUE" and gap["currencyId"] == 2]
    require(totals["missingAccountImages"] == totals["differences"] == totals["possibleOverlaps"] == 0
            and totals["matched"] == 20 - len(expected) and totals["unresolvedTransfers"] == len(expected)
            and len(report["gaps"]) == len(expected) and sorted(observed) == sorted(expected),
            "Restored balances must leave only the predicted incoming refusals unresolved")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--plan", type=Path, default=Path(__file__).with_name("shellnet-probe.json"))
    parser.add_argument("--wasm", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(payments(json.loads(args.plan.read_bytes()), args.wasm.read_bytes()), indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, TypeError, OverflowError, ValueError) as error:
        sys.exit(f"avm_probe: {error}")

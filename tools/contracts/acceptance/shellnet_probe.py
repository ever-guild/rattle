#!/usr/bin/env python3
"""Opt-in Shellnet experiment. Use the already published probe with fresh disposable keys."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import struct
import subprocess
import sys
import tempfile
import time

from blake3 import blake3
from avm_probe import AVM12, AVM12_LIMITS, UNIT, Account, check_published, digest, require, schedule
from probe_stand import check

NODE = "https://shellnet-1.testbk.ackinacki.org"
BM = "https://shellnet.ackinacki.org"
MINTER = "51f87c509122d9596d67f96e05f84bfdeb506ffa7cd70426a2d9109be3409896"
SALT = b"wc-remote"
SDK = "c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff"
SDK_080 = "4149073fea962bf0e6cafe27df8bd1d9df5b5bb2bb8222f9292362e56299df00"


def verify(sdk, guest, boundaries=False, limits=False, *, avm12=False, thresholds=False):
    require(not thresholds or avm12, "Thresholds require AVM 1.2")
    sums = (sdk / "SHA256SUMS").read_bytes()
    require(not avm12 or not (limits or boundaries), "Expected ordinary AVM 1.2 payments")
    require(hashlib.sha256(sums).hexdigest() == (SDK_080 if avm12 else SDK),
            "Wrong SDK for this probe schedule")
    hashes = {path: h for h, path in (line.split("  ", 1) for line in sums.decode().splitlines())}
    for path in ("bin/avm-local-stand", "profiles/wasmtime-release-profile.v1",
                 "examples/wallet/shellnet-shell-minter.acab", "examples/wallet/shellnet_read.py"):
        require(hashlib.sha256((sdk / path).read_bytes()).hexdigest() == hashes[path],
                f"Wrong SDK file {path}")
    if limits:
        from probe_limits import CODE, SELECTION, check_limits
        check_limits(guest)
        return {"schema": "wc/avm-limits/1", "network": "shellnet", "genesis": "shellnet-avm-" + "22" * 32,
                "codeHash": CODE, "selectedCodeId": SELECTION}
    result = check(guest, boundaries=boundaries, avm12=avm12, thresholds=thresholds)
    require(result["verified"] == 8, "Run all eight probe cases locally first")
    if avm12:
        check_published(guest, result, thresholds=thresholds)
    published = json.loads(Path(__file__).with_name("shellnet-probe.json").read_bytes())
    code = blake3((guest / "contract.wasm").read_bytes()).hexdigest()
    require(code == published["codeHash"], "Expected the published probe Wasm")
    plan = {k: published[k] for k in ("schema", "network", "genesis", "selectedCodeId", "codeHash")}
    if avm12:
        plan["schema"] = AVM12_LIMITS if thresholds else AVM12
    return plan


def peer_payload(address, owner, selection):
    header = bytearray(288)
    header[:4] = b"ACDP"
    header[8:136] = selection
    header[136:168] = bytes.fromhex(owner)
    header[168:200] = blake3(b"").digest()
    struct.pack_into("<H", header, 266, len(SALT))
    return "0x" + address.replace(":", "") + (header + SALT).hex()


def check_image(actor, row, plan):
    # Both readers use the same provider. Rebuild the image used by replay.
    opening = Account(actor, digest(plan["selectedCodeId"]))
    require(0 < opening.balance < 2**128, "Expected a funded opening account")
    expected, _ = opening.image()
    require(row["account_hash"] == expected and row["balances"] == {"2": actor["balance"]},
            f"Opening image differs for {opening.address}")


def check_opening(snapshot, actor, row, plan):
    check_image(actor, row, plan)
    address = actor["address"]
    account = snapshot["account"]
    require(account["state"] == row["state"] == "active"
            and account["storageDue"] is None and row["storage_due_payment"] is None
            and account["storageBytes"] == str(row["storage_bytes"]) == "107"
            and account["lastPaid"] == str(row["storage_last_paid"]),
            f"Unusable opening storage for {address}")
    data = bytes.fromhex(row["data"])
    require(snapshot["receiver"] == address
            and account["accountId"] == row["account_id"] == address.split(":")[1]
            and account["codeHash"] == row["code_hash"] == plan["codeHash"]
            and account["dataBytes"] == str(len(data)) == "48"
            and account["dataHash"] == blake3(data).hexdigest()
            and account["accountHash"] == row["account_hash"]
            and account["lastTransLt"] == str(row["last_trans_lt"])
            and account["balances"] == [{"ecc": "2", "amount": actor["balance"]}],
            f"Opening snapshot differs for {address}")
    initial = [e for e in snapshot["events"]["records"] if e["name"] == "avm.account.init"]
    require(len(initial) == 1 and initial[0]["initialSelection"]["selectedCode"] == plan["selectedCodeId"],
            f"Expected one initialization with the published probe for {address}")


def capture_openings(driver, out, plan, observed):
    for role, row in observed.items():
        actor = plan["actors"][role]
        if driver is None:
            check_image(actor, row, plan)
            continue
        address = actor["address"]
        path = out / f"base-{role}"
        result = subprocess.run([driver, "capture", "--target", "acki-avm-v2",
                                 "--network", "shellnet", "--genesis", plan["genesis"],
                                 "--endpoint", BM, "--events", "--account", address, "--out", path],
                                capture_output=True, timeout=180)
        path.with_suffix(".json").write_bytes(result.stdout)
        require(result.returncode == 0, f"Could not capture {role} before payment")
        check_opening(json.loads(result.stdout)["snapshot"], actor, row, plan)


def submit(sdk, guest, out, private, plan, capture_driver=None):
    profile = sdk / "profiles/wasmtime-release-profile.v1"
    wallet = sdk / "examples/wallet"
    cli = sdk / "bin/avm-local-stand"
    limits = plan.get("schema") == "wc/avm-limits/1"
    avm12 = plan["schema"] in (AVM12, AVM12_LIMITS)
    endpoint = ["--network", "shellnet"] if avm12 else ["--endpoint", NODE]
    external = UNIT if avm12 else 1000
    setup_fee = UNIT if avm12 else 100_000
    keys = {}
    for role in ("sender", "remote"):
        keys[role] = private / role
        keys[role].write_text(secrets.token_hex(32) + "\n")

    def invoke(label, command, key, *args, quote=False):
        result = subprocess.run([cli, command, *endpoint, "--wasmtime-profile", profile,
                                 "--key", keys[key], *args], capture_output=True, timeout=360)
        (out / f"{label}.json").write_bytes(result.stdout)
        require(result.returncode == 0, f"{label} failed. Inspect its outcome before another run")
        reply = json.loads(result.stdout)
        if not quote:
            require(reply["outcome"]["status"] == "consumed", f"{label} was not consumed")
            print(f"{label} {reply['outcome']['message_hash']}", flush=True)
        return reply

    def deploy(role, quote):
        salt = b"wc-sender" if role == "sender" else SALT
        return invoke(("quote-" if quote else "deploy-") + role, "network-deploy", role,
                      "--wasm", guest / "contract.wasm", "--descriptor", guest / "contract.descriptor",
                      "--acab", guest / "contract.acab", "--committed", "--init-json", "null",
                      "--salt-hex", salt.hex(), "--fuel-fee-shells", str(setup_fee),
                      *(["--quote-address"] if quote else []), quote=quote)

    def call(label, method, args, fee=external):
        mint = method == "shellnet.mint"
        destination = f"{MINTER}:{MINTER}" if mint else addresses["sender"]
        abi = wallet / "shellnet-shell-minter.acab" if mint else guest / "contract.acab"
        return invoke(label, "network-call", "sender", "--address", destination,
                      "--acab", abi, "--method", method, "--args-json", json.dumps(args),
                      "--fuel-fee-shells", str(fee))["outcome"]["message_hash"]

    def wait(role, ready):
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            reply = subprocess.run([sys.executable, "-I", wallet / "shellnet_read.py",
                                    "account", BM, addresses[role]], capture_output=True, timeout=30)
            if reply.returncode == 0:
                row = json.loads(reply.stdout)
                if ready(row):
                    return row
            time.sleep(2)
        raise ValueError(f"No matching {role} account observation after 120 seconds")

    def active(row):
        return row["state"] == "active" and row["code_hash"] == plan["codeHash"]

    quotes = {role: deploy(role, True) for role in keys}
    addresses = {role: q["address"] for role, q in quotes.items()}
    for q in quotes.values():
        require(q["code_hash"] == plan["codeHash"] and q["selected_code_id"] == plan["selectedCodeId"],
                "Unexpected SDK deployment quote")
    if limits:
        from probe_limits import send_limits
        send_limits(plan, out, addresses, call, deploy, wait, active)
        return
    addresses["local"] = addresses["sender"].split(":")[0] + ":" + addresses["remote"].split(":")[1]
    require(len(set(addresses.values())) == 3, "Expected three distinct probe addresses")
    for role, address in addresses.items():
        amount = 10_000_000 if role == "sender" else 5_000_000
        if avm12:
            amount = (160 if role == "sender" else 30) * UNIT
        call("mint-" + role, "shellnet.mint", {"destination": address, "amount": amount,
             "fuel_fee_shells": UNIT if avm12 else 1, "method_id": 6078889363790058313}, setup_fee)
        wait(role, lambda r: r["state"] == "no_code" and r["balances"] == {"2": str(amount)})
    deployed = {}
    for role in keys:
        require(deploy(role, False)["address"] == addresses[role], "Deploy and quote differ")
        deployed[role] = wait(role, active)
    sender_lt = deployed["sender"]["last_trans_lt"]
    remote = deployed["remote"]
    selection = bytes.fromhex(plan["selectedCodeId"] + quotes["remote"]["package_id"] + plan["codeHash"])
    selection += blake3((guest / "contract.descriptor").read_bytes()).digest()
    call("deploy-local", "route.deploy", peer_payload(addresses["local"], remote["data"][:64], selection))

    plan.update(actors={}, calls=[])
    observed = {}
    for role, address in addresses.items():
        # route.deploy charges the sender before the first payment.
        if role == "sender":
            row = wait(role, lambda r: active(r) and r["last_trans_lt"] > sender_lt)
        else:
            row = wait(role, active)
        require(len(row["data"]) == 96 and row["data"][64:] == "00" * 16 and row["storage_bytes"] == 107,
                f"Unexpected {role} initial state")
        plan["actors"][role] = {"address": address, "ownerId": row["data"][:64],
                                "balance": row["balances"]["2"], "lastPaid": row["storage_last_paid"]}
        observed[role] = row
    (out / "initial.json").write_text(json.dumps(observed, indent=2) + "\n")
    capture_openings(capture_driver, out, plan, observed)
    for peer, mode, reserve in schedule(plan["schema"]):
        name = f"pay-{peer}-{mode}"
        data = bytes([mode]) + bytes.fromhex(addresses[peer].replace(":", ""))
        data += (5).to_bytes(16, "little") + reserve.to_bytes(16, "little")
        origin = call(name, "route.pay", "0x" + data.hex())
        # Pace the next send on fresh observations. Only the later block
        # replay can check both queue deliveries and the account changes.
        target = wait(peer, lambda r: active(r) and r["last_trans_lt"] > observed[peer]["last_trans_lt"])
        sender = wait("sender", lambda r: active(r) and r["last_trans_lt"] > target["last_trans_lt"])
        observed[peer], observed["sender"] = target, sender
        (out / f"{name}-reads.json").write_text(json.dumps([sender, target], indent=2) + "\n")
        plan["calls"].append({"peer": peer, "mode": mode, "originId": origin})
    (out / "trial.json").write_text(json.dumps(plan, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--submit-shellnet", action="store_true", required=True,
                        help="Send test transactions on public Shellnet")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--avm-1-2", action="store_true", help="Use the published guest on AVM 1.2")
    modes.add_argument("--limits", action="store_true", help="Send two mints, two deploys and six limit tests")
    modes.add_argument("--boundaries", action="store_true", help="Use reserves around zero and the FUEL cap")
    parser.add_argument("--thresholds", action="store_true", help="Test the AVM 1.2 memory and final fees")
    parser.add_argument("--sdk-run", type=Path, required=True, help="Local output of avm-probe.sh or avm-limits.sh")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--capture-bases", type=Path, metavar="DRIVER",
                        help="Save and compare all three account captures before paying")
    args = parser.parse_args()
    if args.capture_bases:
        if args.limits:
            parser.error("--capture-bases requires the eight-payment trial")
        args.capture_bases = args.capture_bases.resolve(strict=True)
        if not args.capture_bases.is_file() or not os.access(args.capture_bases, os.X_OK):
            parser.error("Expected an executable rattle-contract driver")
    os.umask(0o077)
    sdk = Path(os.environ["SDK_SOURCE"]).resolve(strict=True)
    plan = verify(sdk, args.sdk_run, args.boundaries, args.limits, avm12=args.avm_1_2,
                  thresholds=args.thresholds)
    if args.boundaries:
        plan["schema"] = "wc/avm-probe/2"
    args.out.mkdir(parents=True)
    with tempfile.TemporaryDirectory(prefix="wc-probe-") as private:
        submit(sdk, args.sdk_run, args.out, Path(private), plan, args.capture_bases)
    print(f"Read the block window for {args.out / 'trial.json'}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, TypeError, ValueError, subprocess.TimeoutExpired) as error:
        sys.exit(f"shellnet_probe: {error}")

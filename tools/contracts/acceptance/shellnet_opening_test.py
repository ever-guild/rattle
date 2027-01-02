"""Check the read barrier before the first payment without contacting Shellnet."""
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from blake3 import blake3
from shellnet_probe import check_opening, submit


class FirstPayment(Exception):
    pass


def image_hash(selection, amount):
    # Encode one ECC 2 balance and the probe's empty 48-byte state.
    raw = b"\0" + bytes.fromhex(selection) + struct.pack("<HI", 1, 2)
    raw += int(amount).to_bytes(16, "little") + struct.pack("<I", 48) + bytes(48)
    return blake3(raw).hexdigest()


def capture(address, row, selection):
    account = dict(accountId=row["account_id"], accountHash=row["account_hash"],
                   state="active", storageDue=None, storageBytes="107", dataBytes="48",
                   lastPaid=str(row["storage_last_paid"]), codeHash=row["code_hash"],
                   dataHash=blake3(bytes.fromhex(row["data"])).hexdigest(),
                   lastTransLt=str(row["last_trans_lt"]),
                   balances=[{"ecc": k, "amount": v} for k, v in row["balances"].items()])
    init = dict(name="avm.account.init", initialSelection=dict(selectedCode=selection))
    return dict(receiver=address, account=account, events=dict(records=[init]))


class OpeningTest(unittest.TestCase):
    def test_capture_must_match_the_sdk_before_payment(self):
        plan = dict(codeHash="code", selectedCodeId="ab" * 32)
        actor = dict(address="01" * 32 + ":" + "02" * 32, ownerId="00" * 32, balance="100", lastPaid=3)
        row = dict(account_id="02" * 32, account_hash=image_hash(plan["selectedCodeId"], 100),
                   last_trans_lt=21, balances={"2": "100"},
                   storage_last_paid=3, state="active", storage_due_payment=None,
                   storage_bytes=107, code_hash="code", data="00" * 48)
        snapshot = capture(actor["address"], row, plan["selectedCodeId"])
        check_opening(snapshot, actor, row, plan)
        for key, value in (("account_hash", "old"), ("last_trans_lt", 20), ("balances", {"2": "99"}),
                           ("storage_due_payment", "1"), ("storage_bytes", 106), ("state", "frozen"),
                           ("storage_last_paid", 2), ("data", "01" * 48), ("code_hash", "other")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                check_opening(snapshot, actor, {**row, key: value}, plan)
        with self.assertRaises(ValueError):
            duplicate = dict(snapshot["account"], balances=snapshot["account"]["balances"] * 2)
            check_opening({**snapshot, "account": duplicate}, actor, row, plan)
        init, = snapshot["events"]["records"]
        for records in ([], [init, init]):
            with self.assertRaises(ValueError):
                check_opening({**snapshot, "events": {"records": records}}, actor, row, plan)
        with self.assertRaises(ValueError):
            check_opening({**snapshot, "receiver": "b:a"}, actor, row, plan)

    def test_sender_after_peer_deployment(self):
        for lag in (0, 1, 3):
            with self.subTest(lag=lag):
                self.run_trial(lag)

    def test_invalid_third_capture_stops_before_payment(self):
        for field, value in (("storageDue", "1"), ("storageBytes", "106"),
                             ("state", "frozen"), ("selectedCode", "wrong")):
            with self.subTest(field=field):
                self.run_trial(0, (field, value))

    def test_bad_image_shared_by_both_readers_stops_before_payment(self):
        for fault in ("hash", "currency"):
            for driver in (True, False):
                with self.subTest(fault=fault, driver=driver):
                    self.run_trial(0, fault=fault, driver=driver)

    def run_trial(self, lag, change=None, fault=None, driver=True):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "contract.descriptor").write_bytes(b"descriptor")
            code = "ab" * 32
            selection = "cd" * 32
            sender = "01" * 32 + ":" + "02" * 32
            remote = "03" * 32 + ":" + "04" * 32
            balances = {}
            deployed = set()
            reads = []
            captures = []
            observed = {}

            def run(cmd, **kwargs):
                def arg(flag):
                    return cmd[cmd.index(flag) + 1]
                if cmd[1] == "capture":
                    addr = arg("--account")
                    captures.append(addr)
                    snapshot = capture(addr, observed[addr], selection)
                    if len(captures) == 3 and change:
                        field, value = change
                        if field == "selectedCode":
                            snapshot["events"]["records"][0]["initialSelection"][field] = value
                        else:
                            snapshot["account"][field] = value
                    row = dict(snapshot=snapshot)
                elif cmd[1] == "-I":
                    addr = cmd[-1]
                    active = addr in deployed
                    current = False
                    if addr == sender and len(deployed) == 3:
                        reads.append(addr)
                        self.assertLessEqual(len(reads), lag + 1)
                        current = len(reads) > lag
                    row = dict(state="active" if active else "no_code", code_hash=code,
                               last_trans_lt=11 if current else 10, data="00" * 48,
                               account_id=addr.split(":")[1],
                               storage_bytes=107, storage_last_paid=3, storage_due_payment=None,
                               balances={"2": str(balances[addr] - int(current))})
                    row["account_hash"] = image_hash(selection, row["balances"]["2"])
                    if addr == sender.split(":")[0] + ":" + remote.split(":")[1] and active:
                        if fault == "hash":
                            row["account_hash"] = "ff" * 32
                        elif fault == "currency":
                            row["balances"]["7"] = "1"
                    observed[addr] = row
                else:
                    row = {"outcome": {"status": "consumed", "message_hash": code}}
                    if cmd[1] == "network-deploy":
                        addr = sender if arg("--key").name == "sender" else remote
                        row.update(address=addr, code_hash=code, selected_code_id=selection, package_id=code)
                        if "--quote-address" not in cmd:
                            deployed.add(addr)
                    elif arg("--method") == "shellnet.mint":
                        args = json.loads(arg("--args-json"))
                        balances[args["destination"]] = args["amount"]
                    elif arg("--method") == "route.deploy":
                        deployed.update(balances)
                    else:
                        self.assertEqual(arg("--method"), "route.pay")
                        raise FirstPayment
                return subprocess.CompletedProcess(cmd, 0, json.dumps(row).encode())

            plan = dict(schema="wc/avm-probe/1", codeHash=code, selectedCodeId=selection, genesis="test")
            with patch("shellnet_probe.subprocess.run", run), patch("shellnet_probe.time.sleep"), \
                    patch("builtins.print"), self.assertRaises(ValueError if change or fault else FirstPayment):
                submit(root, root, root, root, plan, root / "driver" if driver else None)
            self.assertEqual(len(set(captures)), 3 if driver else 0)
            saved = json.loads((root / "initial.json").read_bytes())["sender"]
            self.assertEqual(saved["last_trans_lt"], 11)
            self.assertEqual(plan["actors"]["sender"]["balance"], "9999999")
            self.assertEqual(len(reads), lag + 1)


if __name__ == "__main__":
    unittest.main()

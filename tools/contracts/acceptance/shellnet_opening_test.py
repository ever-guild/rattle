"""Check the read barrier before the first payment without contacting Shellnet."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from blake3 import blake3
from shellnet_probe import check_opening, submit


class FirstPayment(Exception):
    pass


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
        plan = dict(codeHash="code", selectedCodeId="selection")
        row = dict(account_id="b", account_hash="hash", last_trans_lt=21, balances={"2": "100"},
                   storage_last_paid=3, state="active", storage_due_payment=None,
                   storage_bytes=107, code_hash="code", data="00" * 48)
        snapshot = capture("a:b", row, "selection")
        check_opening(snapshot, "a:b", row, plan)
        for key, value in (("account_hash", "old"), ("last_trans_lt", 20), ("balances", {"2": "99"}),
                           ("storage_due_payment", "1"), ("storage_bytes", 106), ("state", "frozen"),
                           ("storage_last_paid", 2), ("data", "01" * 48), ("code_hash", "other")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                check_opening(snapshot, "a:b", {**row, key: value}, plan)
        init, = snapshot["events"]["records"]
        for records in ([], [init, init]):
            with self.assertRaises(ValueError):
                check_opening({**snapshot, "events": {"records": records}}, "a:b", row, plan)
        with self.assertRaises(ValueError):
            check_opening(snapshot, "b:a", row, plan)

    def test_sender_after_peer_deployment(self):
        for lag in (0, 1, 3):
            with self.subTest(lag=lag):
                self.run_trial(lag)

    def test_invalid_third_capture_stops_before_payment(self):
        for field, value in (("storageDue", "1"), ("storageBytes", "106"),
                             ("state", "frozen"), ("selectedCode", "wrong")):
            with self.subTest(field=field):
                self.run_trial(0, (field, value))

    def run_trial(self, lag, change=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "contract.descriptor").write_bytes(b"descriptor")
            code = "ab" * 32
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
                    snapshot = capture(addr, observed[addr], code)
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
                               account_id=addr.split(":")[1], account_hash=code,
                               storage_bytes=107, storage_last_paid=3, storage_due_payment=None,
                               balances={"2": str(balances[addr] - int(current))})
                    observed[addr] = row
                else:
                    row = {"outcome": {"status": "consumed", "message_hash": code}}
                    if cmd[1] == "network-deploy":
                        addr = sender if arg("--key").name == "sender" else remote
                        row.update(address=addr, code_hash=code, selected_code_id=code, package_id=code)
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

            plan = dict(schema="wc/avm-probe/1", codeHash=code, selectedCodeId=code, genesis="test")
            with patch("shellnet_probe.subprocess.run", run), patch("shellnet_probe.time.sleep"), \
                    patch("builtins.print"), self.assertRaises(ValueError if change else FirstPayment):
                submit(root, root, root, root, plan, root / "driver")
            self.assertEqual(len(set(captures)), 3)
            saved = json.loads((root / "initial.json").read_bytes())["sender"]
            self.assertEqual(saved["last_trans_lt"], 11)
            self.assertEqual(plan["actors"]["sender"]["balance"], "9999999")
            self.assertEqual(len(reads), lag + 1)


if __name__ == "__main__":
    unittest.main()

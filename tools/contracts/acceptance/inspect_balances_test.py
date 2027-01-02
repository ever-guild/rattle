"""Offline regression checks for the independent balance calculation."""
import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest

from inspect_balances import check_bases, main, mutations


class BalanceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.update = {"dappId": "a", "accountId": "b", "body": None}
        self.block = {"blockId": "x", "accountUpdates": [self.update],
                      "queueInternal": [], "economicsRecords": []}
        self.row = {"block": "x", "account": "a:b", "currencyId": 2,
                    "before": None, "after": None, "beforePresent": None, "afterPresent": None,
                    "credit": "0", "debit": "0", "burn": "0", "incoming": "0", "outgoing": "0",
                    "records": [], "transfers": [], "residual": None}
        self.totals = {"scope": "whole-account-block", "missingAccountImages": 1, "matched": 0,
                       "differences": 0, "possibleOverlaps": 0, "unresolvedTransfers": 0,
                       "rows": [self.row]}
        self.report = {"selection": {"reconcile": True}, "exit": 5,
                       "graph": {"observations": [{"block": "x", "message": {
                           "location": "consumed", "destination": "a:b"}}]},
                       "economics": {"reconciliation": self.totals},
                       "gaps": [{"code": "ACCOUNT_IMAGE_UNAVAILABLE", "block": "x", "account": "a:b"}]}

    def check_report(self):
        (self.root / "history.json").write_text(json.dumps({"blockAssertions": [self.block]}))
        (self.root / "report.json").write_text(json.dumps(self.report))
        with contextlib.redirect_stdout(io.StringIO()):
            main(self.root)

    def test_challenge_changes_one_balance_at_a_time(self):
        rows = self.totals["rows"]
        rows.append(dict(self.row, before="0", after="0", residual="0"))
        changed = dict(mutations(json.dumps(self.report)))
        self.assertEqual(set(changed), {"before", "after", "residual"})
        for field, data in changed.items():
            index = int(field == "residual")
            original = rows[index][field]
            rows[index][field] = "1" if index else "0"
            self.assertEqual(json.loads(data), self.report)
            rows[index][field] = original

    def test_base_requires_the_same_account_hash_and_balance(self):
        base = {"receiver": "a:b", "anchor": "latest-only", "indexSha256": "index",
                "accountHash": "old", "balances": []}
        history = {"source": {"baseImages": [base]}, "blockAssertions": [self.block]}
        self.report["coverage"] = {"baseIndexes": ["index"]}
        self.update["body"] = {"oldHash": "old", "previousBalances": []}
        check_bases(history, self.report)
        for key, wrong in (("receiver", "a:c"), ("accountHash", "new"), ("balances", None),
                           ("indexSha256", "other"), ("anchor", "final")):
            with self.subTest(key=key), self.assertRaises(SystemExit):
                check_bases({**history, "source": {"baseImages": [{**base, key: wrong}]}}, self.report)

    def test_null_body_is_unknown(self):
        self.check_report()
        self.row["before"] = "0"
        with self.assertRaisesRegex(SystemExit, "rows"):
            self.check_report()

    def test_missing_image_needs_the_correct_gap(self):
        self.report["gaps"].clear()
        with self.assertRaisesRegex(SystemExit, "ACCOUNT_IMAGE_UNAVAILABLE"):
            self.check_report()

    def test_known_empty_image_and_signed_difference(self):
        self.update["body"] = {"previousBalances": [], "nextBalances": [{"currencyId": 2, "amount": "1"}]}
        self.row.update(before="0", beforePresent=False, after="1", afterPresent=True, residual="-1")
        self.totals.update(missingAccountImages=0, differences=1)
        self.report["gaps"][0].update(code="UNEXPLAINED_BALANCE", currencyId=2, residual="-1")
        self.check_report()
        self.report["gaps"][0]["residual"] = "1"
        with self.assertRaisesRegex(SystemExit, "UNEXPLAINED_BALANCE"):
            self.check_report()


if __name__ == "__main__":
    unittest.main()

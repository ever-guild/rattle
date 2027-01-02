import unittest
from types import SimpleNamespace

from avm_probe import AVM12, AVM12_LIMITS, check_restored, delivery_charge, predict, schedule
from partition_candidates import candidates


class ScheduleTests(unittest.TestCase):
    def test_v1_schedule_keeps_existing_eight_shell_reserve(self):
        self.assertEqual(schedule("wc/avm-probe/1"), [
            (peer, mode, 8)
            for peer in ("local", "remote")
            for mode in range(1, 5)
        ])

    def test_v2_schedule_uses_boundary_reserves(self):
        self.assertEqual(schedule("wc/avm-probe/2"), [
            ("local", 1, 0), ("local", 2, 1), ("local", 3, 1031), ("local", 4, 1032),
            ("remote", 1, 1), ("remote", 2, 1), ("remote", 3, 1031), ("remote", 4, 1032),
        ])

    def test_different_blocks_in_one_second_cannot_use_the_local_price(self):
        actor = SimpleNamespace(dapp="same")
        for index in range(3):
            ids = ["01" * 32] * 3
            ids[index] = "02" * 32
            with self.subTest(index=index), self.assertRaisesRegex(ValueError, "spans blocks"):
                predict({"times": [15, 15, 15], "blockIds": ids}, actor, actor)

    def test_avm12_prices_the_published_guest_in_base_units(self):
        rows = schedule(AVM12)
        self.assertEqual(rows, [(peer, mode, 8_000_000_000)
                                for peer in ("local", "remote") for mode in range(1, 5)])
        self.assertEqual([delivery_charge(peer, mode) for peer, mode, _ in rows],
                         [0] * 4 + [24_434_000, 23_640_000] * 2)

    def test_restored_gaps_follow_the_refused_delivery(self):
        for schema, statuses in [(AVM12, [0, 1601, 0, 1601] * 2),
                                 (AVM12_LIMITS, [0, 1601, 0, 1601, 56, 56, 0, 1601])]:
            with self.subTest(schema=schema):
                plan = dict(schema=schema, calls=[])
                predicted = dict(calls=[])
                gaps = []
                for i, status in enumerate(statuses):
                    peer = "local" if i < 4 else "remote"
                    plan["calls"].append(dict(messageId=i, blockIds=[i, i + 10, i + 20]))
                    predicted["calls"].append(dict(messageId=i, destination=peer,
                                                   callback=dict(remoteStatus=status)))
                    if status:
                        gaps.append(dict(block=i + 10, account=peer, currencyId=2,
                                         code="UNRESOLVED_INCOMING_VALUE"))
                totals = dict(missingAccountImages=0, differences=0, possibleOverlaps=0,
                              matched=20 - len(gaps), unresolvedTransfers=len(gaps))
                report = dict(gaps=gaps, economics=dict(reconciliation=totals))
                check_restored(plan, predicted, report)
                gaps[0]["block"] = 10
                with self.assertRaisesRegex(ValueError, "predicted incoming refusals"):
                    check_restored(plan, predicted, report)

    def test_unknown_schema_is_rejected(self):
        with self.assertRaises(ValueError):
            schedule("wc/avm-probe/3")


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.route = dict(messageId="id", originBlock="a", deliveryBlock="b",
                          differentProviderThreads=True)
        self.call = dict(messageId="id", source="from", destination="to", sameDapp=True,
                         deploy=False, callback=None, reserveShells="8", value=[],
                         evidence=[dict(block="a", location="produced", providerThread="first"),
                                   dict(block="b", location="consumed", providerThread="second")])
        self.report = dict(indexSha256="digest", network="test", genesis="fixture",
                           findings=dict(routes=dict(cases=[self.route], unpaired=[]),
                                         links=dict(calls=[self.call]), ledger=dict(groups=[])))

    def test_candidate_cannot_certify_split(self):
        result = candidates(self.report)
        self.assertEqual(len(result["candidates"]), 1)
        self.assertEqual(result["targetSplit"], "unobserved")
        self.assertEqual(result["settlement"], "unknown")

    def test_same_thread_and_inconsistent_projection(self):
        self.call["evidence"][1]["providerThread"] = "first"
        with self.assertRaises(ValueError):
            candidates(self.report)
        self.route["differentProviderThreads"] = False
        self.assertEqual(candidates(self.report)["candidates"], [])

    def test_reserve_burn_does_not_depend_on_a_thread_change(self):
        self.call["evidence"][1]["providerThread"] = "first"
        self.route["differentProviderThreads"] = False
        group = dict(block="b", receiver="to", messages=["id"], otherInputs=0,
                     reserveShells="8", reason1Credit="5", reason1Burn="3")
        ledger = self.report["findings"]["ledger"]
        ledger["groups"] = [group]
        result = candidates(self.report)
        self.assertEqual(result["candidates"], [])
        self.assertEqual(result["reserveBurns"][0]["receiverGroup"], group)
        self.assertEqual(result["targetSplit"], "unobserved")
        self.assertEqual(result["settlement"], "unknown")
        for change in (dict(block="a"), dict(receiver="from"), dict(messages=["id", "other"]),
                       dict(otherInputs=1), dict(reserveShells="7"), dict(reason1Credit="6"),
                       dict(reason1Burn="0", reason1Credit="8"), dict(reason1Burn=None)):
            with self.subTest(change=change):
                ledger["groups"] = [{**group, **change}]
                self.assertEqual(candidates(self.report)["reserveBurns"], [])

    def test_missing_or_duplicate_delivery(self):
        delivery = self.call["evidence"].pop()
        with self.assertRaises(ValueError):
            candidates(self.report)
        self.call["evidence"].extend([delivery, delivery])
        with self.assertRaises(ValueError):
            candidates(self.report)


if __name__ == "__main__":
    unittest.main()

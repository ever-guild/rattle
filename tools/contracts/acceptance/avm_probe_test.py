import copy
import json
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace

from avm_probe import predict, schedule
from partition_candidates import candidates
from probe_window import derive


class ScheduleTests(unittest.TestCase):
    def test_published_limits_keep_the_six_request_ids_and_times(self):
        plan = json.loads(Path(__file__).with_name("shellnet-limits.json").read_bytes())
        plan["actors"] = {role: dict(address=addr) for role, addr in plan["addresses"].items()}
        sender = plan["addresses"]["sender"]
        peer = plan["addresses"]["remote"]
        blocks, edges = [], []
        for i, call in enumerate(plan["calls"]):
            request = call["messageId"]
            reply = f"reply-{i}"
            for j, (key, address) in enumerate(((call["originId"], sender), (request, peer), (reply, sender))):
                block = f"{i}-{j}"
                edges.append(dict(node=dict(block_id=block, gen_utime=call["times"][j])))
                incoming = dict(messageId=key, destination=address, kind="external" if j == 0 else "internal")
                queue = []
                if j != 2:
                    queue.append(dict(source=address, destination=peer if j == 0 else sender,
                                      messageId=request if j == 0 else reply, location="produced",
                                      deploy=False, vmCredit=False, callback=None if j == 0 else dict(cause=request)))
                blocks.append(dict(blockId=block, incoming=[incoming], queueInternal=queue))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "rpc").mkdir()
            (root / "history.json").write_text(json.dumps(dict(blockAssertions=blocks)))
            data = dict(blockchain=dict(blocks=dict(edges=edges)))
            (root / "rpc/000.response.json").write_text(json.dumps(dict(data=data)))
            self.assertEqual(derive(plan, root, [root], published=True), plan)
            probe = derive(dict(plan, schema="wc/avm-probe/1"), root, [root])
            self.assertEqual(probe["calls"][0]["blockIds"], ["0-0", "0-1", "0-2"])
            for field in ("messageId", "times"):
                changed = copy.deepcopy(plan)
                if field == "messageId":
                    changed["calls"][0][field] = "00" * 32
                else:
                    changed["calls"][0][field][1] += 1
                with self.subTest(field=field), self.assertRaisesRegex(ValueError, "Published request IDs"):
                    derive(changed, root, [root], published=True)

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
                                         links=dict(calls=[self.call])))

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

    def test_missing_or_duplicate_delivery(self):
        delivery = self.call["evidence"].pop()
        with self.assertRaises(ValueError):
            candidates(self.report)
        self.call["evidence"].extend([delivery, delivery])
        with self.assertRaises(ValueError):
            candidates(self.report)


if __name__ == "__main__":
    unittest.main()

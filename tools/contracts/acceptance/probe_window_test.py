import copy
import json
from pathlib import Path
import tempfile
import unittest

from probe_window import derive


class WindowTests(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()

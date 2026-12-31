"""Check that the AVM 1.2 settlement depends on both recorded meters."""
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile

from avm_probe import check_published
from probe_stand import check


def reject(root, detail):
    try:
        check(root, avm12=True)
    except ValueError as error:
        if str(error) == detail:
            return
        raise
    raise AssertionError("A changed meter passed settlement")


def test_meters(source):
    check(source, avm12=True)
    with tempfile.TemporaryDirectory() as work:
        root = shutil.copytree(source, Path(work) / "probe")
        trace = root / "cross-1.tsv"
        rows = trace.read_text().splitlines(keepends=True)
        rows[1] = re.sub(r"fuel_used=(\d+)", lambda m: f"fuel_used={int(m[1]) + 1}", rows[1])
        trace.write_text("".join(rows))
        reject(root, "cross-1 peer: projected account hash differs")
        shutil.copyfile(source / trace.name, trace)

        memory = root / "cross-2-memory.jsonl"
        report = json.loads(memory.read_bytes())
        report["runs"][1]["peak_bytes"] += 65536
        memory.write_text(json.dumps(report))
        reject(root, "cross-2: returned reserve/SHELL differs")


def thresholds(source):
    def verify(root):
        result = check(root, avm12=True, thresholds=True)
        check_published(root, result, thresholds=True)

    verify(source)
    with tempfile.TemporaryDirectory() as work:
        root = shutil.copytree(source, Path(work) / "probe")
        # A capped charge still matches when the trace claims one more FUEL.
        trace = root / "cross-1.tsv"
        rows = trace.read_text().splitlines(keepends=True)
        rows[1] = rows[1].replace("fuel_used=20928", "fuel_used=20929")
        trace.write_text("".join(rows))
        try:
            verify(root)
        except ValueError as error:
            if str(error) != "Published meter differs for cross-1":
                raise
        else:
            raise AssertionError("Changed FUEL passed under a capped charge")
        shutil.copyfile(source / trace.name, trace)

        # The guest proposed a write. The runtime rolled it back.
        peer = root / "cross-1-peer.json"
        data = json.loads(peer.read_bytes())
        state = bytearray.fromhex(data["raw_state"])
        state[34] += 1
        data["raw_state"] = state.hex()
        peer.write_text(json.dumps(data))
        try:
            verify(root)
        except ValueError as error:
            if str(error) != "cross-1 peer: projected state differs":
                raise
        else:
            raise AssertionError("A rolled-back write survived")


if __name__ == "__main__":
    test_meters(Path(sys.argv[1]))
    if len(sys.argv) > 2:
        thresholds(Path(sys.argv[2]))

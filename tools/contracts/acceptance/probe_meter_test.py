"""Check that the AVM 1.2 settlement depends on both recorded meters."""
from copy import deepcopy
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


def split_controls(root, stand):
    from probe_compare import check_split, replay

    cases = check(root, avm12=True, thresholds=True)["cases"]
    calls = replay(root, stand, cases)

    def reject_change(index, change, reason):
        call = deepcopy(calls[index])
        paid = cases[index + 4]
        check_split(call, paid)
        change(call["split"])
        try:
            check_split(call, paid)
        except ValueError as error:
            if str(error) == reason:
                return
            raise
        raise AssertionError(f"Accepted a changed split receipt for {paid['case']}")

    def change_selection(split):
        callback = split["guests"][-1]
        data = bytearray.fromhex(callback["input"])
        data[220] ^= 1
        callback["input"] = data.hex()

    def change_image(split):
        split["images"][split["settlement"]["sender"]]["account_hash"] = "00" * 32

    reject_change(0, change_selection, "Split callback opened the wrong sender image")
    reject_change(1, change_image, "Wrong split account image")
    reject_change(2, lambda c: c["images"][c["settlement"]["receiver"]].update(bytes=106),
                  "Wrong split account image")

    # Status 56 covers both a rolled-back execution and a pre-Wasm rejection.
    reject_change(0, lambda c: c["guests"].pop(1), "Wrong split admission or origin")
    reject_change(1, lambda c: c["guests"].insert(1, calls[1]["guests"][1]),
                  "Wrong split admission or origin")
    reject_change(0, lambda c: c["guests"][1].update(fuel_used=20929), "Split execution or meter differs")
    reject_change(2, lambda c: c["settlement"].update(beneficiary=c["settlement"]["sender"]),
                  "Wrong split reserve or refund")
    reject_change(3, lambda c: c["settlement"].update(returned={}), "Wrong split reserve or refund")


if __name__ == "__main__":
    test_meters(Path(sys.argv[1]))
    if len(sys.argv) > 2:
        thresholds(Path(sys.argv[2]))
    if len(sys.argv) > 3:
        split_controls(Path(sys.argv[2]), Path(sys.argv[3]))

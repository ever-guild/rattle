"""Check that the AVM 1.2 settlement depends on both recorded meters."""
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile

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


if __name__ == "__main__":
    test_meters(Path(sys.argv[1]))

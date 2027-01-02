"""Translate the pinned SDK profile into Wasmtime operator costs."""
import hashlib
from pathlib import Path
import sys

profile = Path(sys.argv[1]).read_bytes()
avm12 = sys.argv[2:] == ["--avm-1-2"]
expected = ("3750bee71ddc0ecb2a42c28e342a11d2f7a800a31f50bd8023ca4afd08775dff" if avm12 else
            "a695a1e5aa78576927f2c5e563202450c20e9eaee3611b6326ba3686fc49e9de")
if hashlib.sha256(profile).hexdigest() != expected or (sys.argv[2:] and not avm12):
    raise SystemExit("Unexpected AVM Wasmtime profile")
fields = dict(line.split("=", 1) for line in profile.decode().splitlines())
print("fn prices() -> wasmtime::OperatorCost {")
print("    let mut op = wasmtime::OperatorCost::new();")
for entry in fields["operator_cost"].removeprefix("op_prices_v1;").split(","):
    name, value = entry.split(":")
    print(f"    op.{name} = {int(value)};")
for entry in fields["variable_operator_costs"].split(","):
    name, value = entry.split(":")
    if name != "others":
        print(f"    op.variable.{name} = {int(value)};")
print("    op\n}")
print(f'pub const PAGE_PRICE: u64 = {int(fields["memory_page_price"])};')
print(f'const _: () = assert!(cfg!(feature = "avm12") == {str(avm12).lower()});')

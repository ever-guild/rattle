contract Branch {
    storage: cell
}

fun onInternalMessage(in: InMessage) {
    val amount = in.body.loadUint(8);
    val limit = in.body.loadUint(8);
    assert (amount > 1) throw 409;
    assert (limit > 7) throw 409;
    var state = contract.getData().beginParse();
    var nested = state.loadRef().beginParse();
    val before = nested.loadUint(32);
    var result = 0;
    if (amount > 10) {
        result = before + amount;
    } else {
        result = before - amount;
    }
    contract.setData(beginCell().storeRef(beginCell().storeUint(result + 2, 32).endCell()).endCell());
}

contract Exceptions {
    storage: cell
}

fun onInternalMessage(in: InMessage) {
    val n = in.body.loadUint(8);
    assert (n > 1) throw 409;
    if (n == 2) {
        val x = in.body.loadUint(200);
        contract.setData(beginCell().storeUint(x, 200).endCell());
        return;
    }
    try {
        val x = in.body.loadUint(200);
        contract.setData(beginCell().storeUint(x, 200).endCell());
    } catch (e) {
        contract.setData(beginCell().storeUint(e, 32).endCell());
    }
}

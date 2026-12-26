contract Balance {
    storage: cell
}

fun onInternalMessage(in: InMessage) {
    assert (contract.getOriginalBalance() > 5) throw 77;
    contract.setData(in.body.toCell());
}

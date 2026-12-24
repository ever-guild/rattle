contract RepeatedInline {
    storage: cell
}

@inline_ref
fun bump(value: int): int {
    return value + 1;
}

fun onInternalMessage(in: InMessage) {
    val first = bump(1);
    val second = bump(first);
    contract.setData(beginCell().storeUint(second, 32).endCell());
}

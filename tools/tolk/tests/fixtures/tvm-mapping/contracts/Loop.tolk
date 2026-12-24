contract Loop {
    storage: cell
}

fun onInternalMessage(in: InMessage) {
    val count = in.body.loadUint(8);
    var i = 0;
    while (i < count - 1) {
        assert (i < 3) throw 409;
        i += 1;
    }
}

struct (0x41444431) Add {
    kind: uint8
    delta: uint32
}

struct CounterState {
    peer: address
    amount: uint32
}

contract Counter {
    storage: CounterState
    incomingMessages: Add
    outgoingMessages: Add
}

fun onInternalMessage(in: InMessage) {
    val a = Add.fromSlice(in.body);
    assert (a.kind != 6) throw 409;
    var state = CounterState.fromCell(contract.getData());
    state.amount += a.delta;
    contract.setData(state.toCell());
    if (a.kind == 0 || a.kind == 3) { return; }
    if (a.kind == 4) {
        createMessage({
            bounce: BounceMode.NoBounce,
            dest: state.peer, value: 10000000,
            body: Add { kind: 0, delta: a.delta }
        }).send(SEND_MODE_REGULAR);
        createMessage({
            bounce: BounceMode.NoBounce,
            dest: state.peer, value: 11000000,
            body: Add { kind: 0, delta: a.delta }
        }).send(SEND_MODE_REGULAR);
        return;
    }
    createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: state.peer, value: 50000000,
        body: Add { kind: a.kind == 5 ? 6 : a.kind + 1, delta: a.delta }
    }).send(SEND_MODE_REGULAR);
}

fun onBouncedMessage(in: InMessageBounced) {
    var state = CounterState.fromCell(contract.getData());
    assert (in.senderAddress == state.peer) throw 410;
    state.amount += 100;
    contract.setData(state.toCell());
}

#![forbid(unsafe_code)]
use avm_contract_sdk::{
    set_owner_key, AccountAddress, CallbackIntent, Caller, CanonicalMessage, Contract,
    CurrencyAmount, MessageInput, MessageOutput, OutboundIntent, StateUpdate,
};

struct Rent;

impl Contract for Rent {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let mut state = vec![0; 48];
        set_owner_key(&mut state, 0, input.deploy().unwrap().owner_id()).unwrap();
        MessageOutput::success(StateUpdate::FullReplace(state))
    }

    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        let mut state = input.state.to_vec();
        if let Caller::External(_) = input.caller {
            let body = input.message.body();
            let (target, method_id, payload, extra, reserve, handler) = match body.len() {
                361 => (&body[..64], 0, body[64..].to_vec(), vec![], 0, false),
                97 if body[0] <= 1 => {
                    // Handler flag, full destination, transferred SHELL, FUEL reserve.
                    state[32] = 1;
                    state[33] += 1;
                    let value = CurrencyAmount {
                        currency_id: 2,
                        amount: u128::from_le_bytes(body[65..81].try_into().unwrap()),
                    };
                    let reserve = u128::from_le_bytes(body[81..].try_into().unwrap());
                    (&body[1..65], 1, vec![1], vec![value], reserve, body[0] == 1)
                }
                _ => return MessageOutput::failure(1600),
            };
            let mut out = MessageOutput::success(StateUpdate::FullReplace(state));
            out.outbound_intents.push(OutboundIntent {
                input_index: 0,
                destination: AccountAddress {
                    dapp_id: target[..32].try_into().unwrap(),
                    account_id: target[32..].try_into().unwrap(),
                },
                fuel_fee_shells: reserve,
                extra,
                method_id,
                body: payload,
            });
            if handler {
                out.callback_intents.push(CallbackIntent {
                    outbound_index: 0,
                    handler_method_id: 2,
                });
            }
            return out;
        }
        let CanonicalMessage::Internal(msg) = input.message else {
            return MessageOutput::failure(1600);
        };
        match (msg.method_id, msg.callback) {
            (1, None) => state[34] += 1,
            (2, Some(reply)) => {
                state[35] += 1;
                state[36..40].copy_from_slice(&reply.status_code.to_le_bytes());
            }
            _ => return MessageOutput::failure(1600),
        }
        MessageOutput::success(StateUpdate::FullReplace(state))
    }
}
avm_contract_sdk::export_message_contract!(Rent);

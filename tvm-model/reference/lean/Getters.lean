import TvmLean.Validation.Oracle.Runner

open Lean TvmLean TvmLeanOracleValidate

private def integer (s : String) : IO Value := do
  let some n := s.toInt? | throw (IO.userError "expected an integer")
  unless (IntVal.num n).signedFits257 do throw (IO.userError "integer overflow")
  return .int (.num n)

private def loadCell (boc : String) : IO Cell := do
  let .ok x := decodeCellBoc boc | throw (IO.userError "invalid BoC")
  return x

private def describe (st : VmState) : IO Json := do
  match st.cc with
  | .ordinary code _ _ _ =>
    if code.bitsRemaining == 0 then
      return .str (if code.refsRemaining == 0 then "return" else "jump")
    let .ok (op, costBits, rest) := decodeCp0WithBits code
      | throw (IO.userError "unrecognized CP0 instruction")
    let width := rest.bitPos - code.bitPos
    return Json.mkObj [
      ("op", .str op.pretty), ("costBits", toJson costBits),
      ("span", toJson width), ("word", .str (toString (bitsToNat (code.readBits width)))),
      ("bits", toJson code.bitsRemaining), ("refs", toJson code.refsRemaining)]
  | .quit _ => return .str "halt"
  | _ => throw (IO.userError "unexpected getter continuation")

private def numbers (v : Value) : IO Json := do
  let .int (.num i) := v | throw (IO.userError "non-integer result")
  return .str (toString i)

def main (args : List String) : IO Unit := do
  let invocation :: codeArg :: dataArg :: addressArg :: amount :: entries := args
    | throw (IO.userError "invocation, code, data, address, balance and getter stack required")
  let code ← loadCell codeArg
  let data ← loadCell dataArg
  let addr ← loadCell addressArg
  let inputs := [hashHex (Cell.hashBytes code), hashHex (Cell.hashBytes data),
    hashHex (Cell.hashBytes addr), amount] ++ entries
  let env : Array Value := #[
    .int (.num 0x076ef1ea), .int (.num 0), .int (.num 0), .int (.num 1750000000),
    .int (.num 0), .int (.num 0), .int (.num 42), .tuple #[← integer amount, .null],
    .slice (Slice.ofCell addr), .null, .cell code, .tuple #[.int (.num 0), .null],
    .int (.num 0), .null, .null, .int (.num 0), .null, .null]
  let base := VmState.initial code 1000000 1000000
  let stack ← entries.toArray.mapM integer
  let mut st := { base with stack, regs := { base.regs with c3 := base.cc, c4 := data, c7 := #[.tuple env] } }
  let mut steps : Array Json := #[]
  for _ in [:128] do
    let site ← describe st
    let res := st.step nativeHost
    let after := match res with
      | .continue s => s
      | .halt _ s => s
    steps := steps.push (Json.mkObj [("site", site), ("height", toJson after.stack.size),
      ("paid", toJson after.gas.gasConsumed)])
    match res with
    | .continue s => st := s
    | .halt raw last =>
      let (ok, final) := last.tryCommit
      unless ok && (raw == -1 || raw == -2) do throw (IO.userError "getter failed")
      let report := Json.mkObj [
        ("invocation", .str invocation), ("inputs", toJson inputs),
        ("exitCode", toJson (-1 - raw)), ("gasConsumed", .str (toString final.gas.gasConsumed)),
        ("stack", .arr (← final.stack.mapM numbers)), ("steps", .arr steps),
        ("committed", .bool final.cstate.committed),
        ("c4", .str (hashHex (Cell.hashBytes final.cstate.c4))),
        ("c5", .str (hashHex (Cell.hashBytes final.cstate.c5)))]
      IO.println report.compress
      return
  throw (IO.userError "getter step bound")

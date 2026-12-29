import TvmLean.Validation.Oracle.Runner

open Lean TvmLean TvmLeanOracleValidate

-- Tuple projection is deliberately bounded independently of VM gas and run fuel.
private def tupleProjectionFuel : Nat := 64

private def cellBocHex (c : Cell) : IO Json := do
  match cellToBocHex? c with
  | some hex => pure (.str hex)
  | none => throw (IO.userError "cellToBocHex failed")

-- A tuple can repeat the same large leaf thousands of times. Keep exact
-- BoCs once, in first-use order, and preserve the type tag at each use.
private def intern (c : Cell) : StateT (Array Cell) IO Json := do
  let cells ← get
  if let some i := cells.findIdx? (· == c) then return toJson i
  set (cells.push c)
  return toJson cells.size

private def valueJson : Nat → Value → StateT (Array Cell) IO Json
  | _, .null => pure <| Json.mkObj [("null", .bool true)]
  | _, .int .nan => pure <| Json.mkObj [("nan", .bool true)]
  | _, .int (.num n) => pure <| Json.mkObj [("int", .str (toString n))]
  | _, .cell c => do
      pure <| Json.mkObj [("cell", ← intern c)]
  | _, .slice s => do
      pure <| Json.mkObj [("slice", ← intern s.toCellRemaining)]
  | _, .builder b => do
      pure <| Json.mkObj [("builder", ← intern b.finalize)]
  | 0, .tuple _ => throw (IO.userError "tuple projection depth exceeded")
  | fuel + 1, .tuple values => do
      let projected ← values.mapM (valueJson fuel)
      pure <| Json.mkObj [("tuple", .arr projected)]
  | _, .cont _ => throw (IO.userError "continuations are unsupported in cells profile")

private def cellPairJson (c4 c5 : Cell) : IO Json := do
  pure <| Json.mkObj [("c4", ← cellBocHex c4), ("c5", ← cellBocHex c5)]

private def observe (raw : Int) (st : VmState) (steps : Nat) : IO Json := do
  let committed ← if st.cstate.committed then
    cellPairJson st.cstate.c4 st.cstate.c5
  else pure Json.null
  let (stack, cells) ← (st.stack.mapM (valueJson tupleProjectionFuel)).run #[]
  return Json.mkObj [
    ("steps", toJson steps),
    ("observation", Json.mkObj [
      ("schema", .str "tvm.cells-lean.v1"), ("kind", .str "halt"),
      ("vmRaw", toJson raw), ("exitCode", toJson (-1 - raw)),
      ("gasConsumed", .str (toString st.gas.gasConsumed)),
      ("gasRemaining", .str (toString st.gas.gasRemaining)),
      ("stack", .arr stack), ("stackCells", .arr (← cells.mapM cellBocHex)),
      ("committed", .bool st.cstate.committed),
      ("liveC4", ← cellBocHex st.regs.c4), ("liveC5", ← cellBocHex st.regs.c5),
      ("committedState", committed)
    ])
  ]

private def initialValue (s : String) : IO Value := do
  if s == "N" then return .null
  let some n := s.toInt? | throw (IO.userError "invalid integer")
  unless (IntVal.num n).signedFits257 do throw (IO.userError "integer out of range")
  return .int (.num n)

-- Keep the oracle's mode-60 c7 seed, the caller's exact BoC, gas limit, fuel,
-- and original integer/null stack arguments.
private def execute (code : Cell) (stack : Stack) (gas : Int) (fuel : Nat) : IO Json := do
  let .halt _ seed := runLean code #[] 0 | throw (IO.userError "missing environment")
  let base := VmState.initial code gas gas
  let mut st := { base with stack := stack, regs := { base.regs with c7 := seed.regs.c7 } }
  for i in [:fuel] do
    match st.step nativeHost with
    | .continue next => st := next
    | .halt raw last =>
      if raw == -1 || raw == -2 then
        let (ok, final) := last.tryCommit
        if !ok then throw (IO.userError "unexpected commit failure")
        return ← observe raw final (i+1)
      return ← observe raw last (i+1)
  return Json.mkObj [("kind", .str "cutoff"), ("steps", toJson fuel)]

def main (args : List String) : IO Unit := do
  let boc :: limit :: bound :: values := args | throw (IO.userError "expected BoC, gas and fuel")
  let .ok code := decodeCellBoc boc | throw (IO.userError "invalid BoC")
  let some gas := limit.toNat? | throw (IO.userError "invalid gas")
  let some fuel := bound.toNat? | throw (IO.userError "invalid fuel")
  let stack ← values.toArray.mapM initialValue
  let result ← execute code stack gas fuel
  IO.println result.compress

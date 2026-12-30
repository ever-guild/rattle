  mkdir src
  printf '%s\n' '{"name":"demo","native-extensions":["nat"]}' > antt-project.json
  cat > src/Lib.antt <<'ANTT'
from Prim.Native.Nat use ℕ, ◌+◌, ◌-◌, ◌≤◌

fits : (limit balance amount : ℕ) →
       balance ≤ limit → amount ≤ limit - balance →
       balance + amount ≤ limit
fits limit balance amount valid room = ?bound
ANTT

  status=0
  "$checker" check --no-cache --goals src > goals.txt || status=$?
  test "$status" -eq 1
  grep -Fq 'goal ?bound' goals.txt
  grep -Fq '⊢ balance + amount ≤ limit' goals.txt
  cat goals.txt

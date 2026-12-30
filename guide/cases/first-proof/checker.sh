  root="${RATTLE_PREFIX:-$HOME/.local}/share/rattle/$tag/wasm"
  checker="$root/support/antt/target/debug/antt"
  test -x "$checker"
  test "$(cat "$root/REVISION")" = "$revision"

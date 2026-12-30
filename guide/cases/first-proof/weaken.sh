  mkdir weaker
  cp antt-project.json weaker/
  mkdir weaker/src
  sed -e 's/balance ≤ limit → //' -e 's/amount valid room/amount room/' src/Lib.antt > weaker/src/Lib.antt
  cd weaker
  status=0
  "$checker" check --no-cache src > diagnostic.txt 2>&1 || status=$?
  cat diagnostic.txt
  test "$status" -eq 1
  grep -Fq 'TacticRefused' diagnostic.txt
  grep -Fq '`balance` = 1, `amount` = 0, `limit` = 0' diagnostic.txt

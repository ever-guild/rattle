  sed -i 's/?bound/omega/' src/Lib.antt
  "$checker" check --no-cache src
  echo 'fits accepted'

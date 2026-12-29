#!/usr/bin/env bash
# Match the compiler to a reviewed Rattle source tree
check_rattle_tree() {
    case $1 in
        f53c459b184c674a1f7613485ce2bb80bc0002c7) ;; # Linked steps
        2d295ef1b13ca03a0868d0ac61e4f2f8fe92d9a5|1d0a4be8db33b0718b19c26f32d8a4ea59bf83a4) ;;
        a1fda38426bb0a77ff666228d451a18d97575981) ;; # Axiom pins
        ccf6dcb29519128faa888b703c18168408eb7bd7) ;; # Linked steps and axiom pins
        *) echo "Unreviewed Rattle tree $1" >&2; return 1 ;;
    esac
}

check_notices() {
    local readme="$1/README.md" other
    if [[ -L $1 || -L $readme || ! -f $readme || ! -s $readme ]] ||
        ! other=$(find "$1" ! -type d ! -type f -print -quit) || [[ -n $other ]]; then
        echo "Expected compiler notices in $readme and only regular files and directories under $1" >&2
        echo "Restore the compiler archive or run rattle/bootstrap/notices.sh before preparing the stage" >&2
        return 1
    fi
}

check_source() {
    local src=$1 revision tree
    check_notices "$src/rattle/build/notices" || return 1
    revision=$(git -C "$src" rev-parse HEAD) || return 1
    if [[ $(cat "$src/rattle/build/REVISION") != "$revision" ]] || ! git -C "$src" diff --quiet HEAD -- rattle; then
        echo "Expected the compiler and Rattle sources from $revision" >&2
        return 1
    fi
    tree=$(git -C "$src" rev-parse HEAD:rattle) || return 1
    check_rattle_tree "$tree" || return 1
    local compiler="$src/rattle/build/rattle"
    [[ -x "$compiler" ]] || { echo "Missing executable compiler at $compiler" >&2; return 1; }
    if [[ $revision == b49407d26f132d3c2dc5433d9f2c59a73d01c19c ]]; then
        echo "f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0  $compiler" | sha256sum --check --quiet
    else
        test "$revision" = "${GITHUB_SHA:?Expected a verified CI compiler}" || return 1
        tar -xOzf "$src/incoming/rattle-linux-x86_64.tar.gz" rattle | cmp - "$compiler"
    fi
}

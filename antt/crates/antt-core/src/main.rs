// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

#![forbid(unsafe_code)]

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() -> std::io::Result<()> {
    use std::io::Write;
    if std::env::args_os().skip(1).eq(["--version"]) {
        return writeln!(
            std::io::stdout().lock(),
            "antt-core {}",
            env!("CARGO_PKG_VERSION")
        );
    }
    antt_core::run(&[])
}

// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! A hidden operator spelling cannot be read as shorter operators in its own declaration.

mod common;

use std::path::PathBuf;
use std::process::{Command, Output};

const OPS: &str = "infixl 20 ◌⊗◌\nabbrev pub ◌⊗◌ : Type 0 → Type 0 → Type 0\nA ⊗ B = ⊥\n\ninfixl 30 ◌!\nabbrev pub ◌! : Type 0 → Type 0\nA ! = A\n";

struct Work(PathBuf);

impl Work {
    fn new() -> Work {
        let dir = option_env!("CARGO_TARGET_TMPDIR")
            .map_or_else(std::env::temp_dir, PathBuf::from)
            .join(format!("antt-hidden-operator-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("project/src")).expect("test directory");
        Work(dir)
    }

    fn write_source(&self, project: &std::path::Path, source: &str) {
        std::fs::write(project.join("src/Lib.antt"), source).expect("source");
        let ops = project.join("src/Ops.antt");
        if source.contains("pub mod Ops") {
            std::fs::write(ops, OPS).expect("operators module");
        } else {
            let _ = std::fs::remove_file(ops);
        }
    }

    fn check(&self, source: &str) -> Output {
        let project = self.0.join("project");
        std::fs::create_dir_all(project.join("src")).expect("project directory");
        std::fs::write(
            project.join("antt-project.json"),
            r#"{"name":"p","axioms":["p.ax"]}"#,
        )
        .expect("project config");
        self.write_source(&project, source);
        Command::new(common::antt_program())
            .current_dir(project)
            .env("ANTT_CACHE_DIR", self.0.join("cache"))
            .env_remove("ANTT_CACHE_DEBUG")
            .args(["check", "--no-cache", "src"])
            .output()
            .expect("antt runs")
    }

    fn fmt(&self, source: &str) -> Output {
        let project = self.0.join("project");
        self.write_source(&project, source);
        Command::new(common::antt_program())
            .current_dir(project)
            .env("ANTT_CACHE_DIR", self.0.join("cache"))
            .env_remove("ANTT_CACHE_DEBUG")
            .args(["fmt", "--stdout", "src/Lib.antt"])
            .output()
            .expect("antt runs")
    }

    fn interface(&self, source: &str) -> Output {
        let project = self.0.join("project");
        self.write_source(&project, source);
        Command::new(common::antt_program())
            .current_dir(&self.0)
            .env("ANTT_CACHE_DIR", self.0.join("cache"))
            .env_remove("ANTT_CACHE_DEBUG")
            .args(["interface", "project", "project.iantt"])
            .output()
            .expect("antt runs")
    }
}

impl Drop for Work {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn output(out: &Output) -> String {
    String::from_utf8_lossy(&[out.stdout.clone(), out.stderr.clone()].concat()).into_owned()
}

#[test]
fn hidden_long_operator_preempts_shorter_readings_and_keeps_valid_notation() {
    let work = Work::new();
    let shorter = "infixl 20 ◌⊗◌\nabbrev ◌⊗◌ : Type 0 → Type 0 → Type 0\nA ⊗ B = ⊥\n\ninfixl 30 ◌!\nabbrev ◌! : Type 0 → Type 0\nA ! = A\n\n";
    let control = format!(
        "abbrev U : Type 0\nU = Unit {{0}}\n\ninfixl 20 ◌⊗◌!\nrecord ◌⊗◌! (A B : Type 0) : Type 0 where\n  f : A ⊗ B !\n"
    );
    let control_out = work.check(&control);
    let control_said = output(&control_out);
    assert_eq!(control_out.status.code(), Some(1), "{control_said}");
    assert!(
        control_said.contains("is not in scope in its own"),
        "{control_said}"
    );

    let valid =
        format!("abbrev U : Type 0\nU = Unit {{0}}\n\n{shorter}valid : Type 0\nvalid = U ⊗ U !\n");
    let valid_out = work.check(&valid);
    assert_eq!(valid_out.status.code(), Some(0), "{}", output(&valid_out));

    let qualified = format!(
        "pub mod Ops\nuse p.Ops\n\nabbrev U : Type 0\nU = Unit {{0}}\n\ninfixl 20 ◌⊗◌!\nrecord ◌⊗◌! (A B : Type 0) : Type 0 where\n  f : A Ops.⊗ B Ops.!\n\nvalid : Type 0\nvalid = U Ops.⊗ U Ops.!\n"
    );
    let qualified_out = work.check(&qualified);
    assert_eq!(
        qualified_out.status.code(),
        Some(0),
        "{}",
        output(&qualified_out)
    );
    let interface_out = work.interface(&qualified);
    assert_eq!(
        interface_out.status.code(),
        Some(0),
        "{}",
        output(&interface_out)
    );
    let formatted_out = work.fmt(&qualified);
    assert_eq!(
        formatted_out.status.code(),
        Some(0),
        "{}",
        output(&formatted_out)
    );
    let formatted = String::from_utf8_lossy(&formatted_out.stdout);
    let after_fmt = work.check(&formatted);
    assert_eq!(after_fmt.status.code(), Some(0), "{}", output(&after_fmt));

    let source = format!(
        "abbrev U : Type 0\nU = Unit {{0}}\n\n{shorter}infixl 20 ◌⊗◌!\nrecord ◌⊗◌! (A B : Type 0) : Type 0 where\n  f : A ⊗ B !\n\nvalid : Type 0\nvalid = U ⊗ U !\n\naxiom ax : U ⊗ U !\n\nboom : ⊥\nboom = ax.f\n"
    );
    let out = work.check(&source);
    let said = output(&out);
    assert_ne!(out.status.code(), Some(0), "{said}");
    assert!(said.contains("is not in scope in its own"), "{said}");
}

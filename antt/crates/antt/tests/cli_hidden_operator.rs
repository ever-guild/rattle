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
        use std::sync::atomic::{AtomicUsize, Ordering};
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = option_env!("CARGO_TARGET_TMPDIR")
            .map_or_else(std::env::temp_dir, PathBuf::from)
            .join(format!("antt-hidden-operator-{}-{id}", std::process::id()));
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
            .args(["check", "--no-cache", "src/Lib.antt"])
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

fn declaration<'a>(doc: &'a serde_json::Value, name: &str) -> &'a serde_json::Value {
    doc["declarations"]
        .as_array()
        .expect("current report API lists declarations")
        .iter()
        .find(|row| row["name"] == name)
        .unwrap_or_else(|| panic!("report has no declaration {name}"))
}

#[test]
fn hidden_operator_refusal_is_preserved_at_project_entry() {
    let work = Work::new();
    let shorter = "infixl 20 ◌⊗◌\nabbrev ◌⊗◌ : Type 0 → Type 0 → Type 0\nA ⊗ B = ⊥\n\ninfixl 30 ◌!\nabbrev ◌! : Type 0 → Type 0\nA ! = A\n\n";
    let hidden = format!(
        "abbrev U : Type 0\nU = Unit {{0}}\n\n{shorter}infixl 20 ◌⊗◌!\nrecord ◌⊗◌! (A B : Type 0) : Type 0 where\n  f : A ⊗ B !\n"
    );
    let source_out = work.check(&hidden);
    let source_said = output(&source_out);
    assert_eq!(source_out.status.code(), Some(1), "{source_said}");
    assert!(
        source_said.contains("is not in scope in its own"),
        "{source_said}"
    );

    let project = work.0.join("project");
    let folder_check = || {
        Command::new(common::antt_program())
            .current_dir(&project)
            .env("ANTT_CACHE_DIR", work.0.join("cache"))
            .env_remove("ANTT_CACHE_DEBUG")
            .args(["check", "--no-cache", "."])
            .output()
            .expect("antt runs")
    };
    let folder_out = folder_check();
    let folder_said = output(&folder_out);
    assert_eq!(folder_out.status.code(), Some(1), "{folder_said}");
    assert!(
        folder_said.contains("is not in scope in its own"),
        "{folder_said}"
    );

    let valid =
        format!("abbrev U : Type 0\nU = Unit {{0}}\n\n{shorter}valid : Type 0\nvalid = U ⊗ U !\n");
    let valid_source_out = work.check(&valid);
    assert_eq!(
        valid_source_out.status.code(),
        Some(0),
        "{}",
        output(&valid_source_out)
    );
    let valid_folder_out = folder_check();
    assert_eq!(
        valid_folder_out.status.code(),
        Some(0),
        "{}",
        output(&valid_folder_out)
    );
}

#[test]
fn hidden_long_operator_is_refused_with_short_operators_from_a_trusted_interface() {
    let work = Work::new();
    let producer = "pub mod Ops\n";
    let producer_out = work.check(producer);
    assert_eq!(
        producer_out.status.code(),
        Some(0),
        "{}",
        output(&producer_out)
    );
    let interface_out = work.interface(producer);
    assert_eq!(
        interface_out.status.code(),
        Some(0),
        "{}",
        output(&interface_out)
    );

    let consumer = work.0.join("consumer");
    std::fs::create_dir_all(consumer.join("src")).expect("consumer source directory");
    std::fs::write(
        consumer.join("antt-project.json"),
        r#"{"name":"consumer","mounts":{"p":"../project.iantt"}}"#,
    )
    .expect("consumer project");
    let check = |source: &str| {
        std::fs::write(consumer.join("src/Lib.antt"), source).expect("consumer source");
        Command::new(common::antt_program())
            .current_dir(&work.0)
            .env("ANTT_CACHE_DIR", work.0.join("cache"))
            .env_remove("ANTT_CACHE_DEBUG")
            .args(["check", "--interfaces", "consumer"])
            .output()
            .expect("antt runs")
    };

    let short_control = "from p.Ops use ◌⊗◌, ◌!\n\nabbrev U : Type 0\nU = Unit {0}\n\nvalid : Type 0\nvalid = U ⊗ U !\n";
    let short_out = check(short_control);
    assert_eq!(short_out.status.code(), Some(0), "{}", output(&short_out));

    let qualified_control = "use p.Ops\n\nabbrev U : Type 0\nU = Unit {0}\n\ninfixl 20 ◌⊗◌!\nrecord ◌⊗◌! (A B : Type 0) : Type 0 where\n  f : A Ops.⊗ B Ops.!\n\nvalid : Type 0\nvalid = U Ops.⊗ U Ops.!\n";
    let qualified_out = check(qualified_control);
    assert_eq!(
        qualified_out.status.code(),
        Some(0),
        "{}",
        output(&qualified_out)
    );

    let hidden = "from p.Ops use ◌⊗◌, ◌!\n\nabbrev U : Type 0\nU = Unit {0}\n\ninfixl 20 ◌⊗◌!\nrecord ◌⊗◌! (A B : Type 0) : Type 0 where\n  f : A ⊗ B !\n";
    let hidden_out = check(hidden);
    let said = output(&hidden_out);
    assert_eq!(hidden_out.status.code(), Some(1), "{said}");
    assert!(said.contains("is not in scope in its own"), "{said}");
}

#[test]
fn approved_axiom_identity_survives_formatting_and_detects_operator_dependency_changes() {
    let work = Work::new();
    let project = work.0.join("project");
    std::fs::write(project.join("antt-project.json"), r#"{"name":"p"}"#).expect("project config");
    let source = "pub mod Ops\nuse p.Ops\n\nabbrev U : Type 0\nU = Unit {0}\n\ninfixl 20 ◌⊗◌!\nrecord ◌⊗◌! (A B : Type 0) : Type 0 where\n  f : A Ops.⊗ B Ops.!\n\naxiom ax : U Ops.⊗ U Ops.!\n\nuses_ax : U Ops.⊗ U Ops.!\nuses_ax = ax\n";
    work.write_source(&project, source);

    let report = |pin: Option<&str>| {
        let mut command = Command::new(common::antt_program());
        command
            .current_dir(&project)
            .env("ANTT_CACHE_DIR", work.0.join("cache"))
            .env_remove("ANTT_CACHE_DEBUG")
            .args(["report", "--no-cache"]);
        if let Some(pin) = pin {
            command.args(["--allow-axioms", pin]);
        }
        command.arg("src/Lib.antt").output().expect("antt runs")
    };
    let document = |out: &Output| {
        serde_json::from_slice::<serde_json::Value>(&out.stdout)
            .unwrap_or_else(|_| panic!("{}", output(out)))
    };
    const AXIOM: &str = "p.ax";

    let candidate = report(None);
    assert_eq!(candidate.status.code(), Some(1), "{}", output(&candidate));
    let candidate_doc = document(&candidate);
    let pin = format!(
        "{AXIOM}={}",
        candidate_doc["axiom_digests"][AXIOM]
            .as_str()
            .expect("candidate axiom digest")
    );
    let before = report(Some(&pin));
    assert_eq!(before.status.code(), Some(0), "{}", output(&before));
    let before = document(&before);
    assert_eq!(before["axioms"], serde_json::json!([AXIOM]));
    assert!(
        before
            .get("axioms_not_accepted")
            .is_none_or(|names| names == &serde_json::json!([]))
    );
    let axiom_kernel = declaration(&before, "ax")["kernel"].clone();
    let use_kernel = declaration(&before, "uses_ax")["kernel"].clone();
    let use_dependencies = declaration(&before, "uses_ax")["depends_on_axioms"].clone();
    assert!(axiom_kernel.is_object() && use_kernel.is_object());
    // The declaration names a local dependency. The approval above names its project too.
    assert_eq!(use_dependencies, serde_json::json!(["ax"]));

    let formatted_out = work.fmt(source);
    assert_eq!(
        formatted_out.status.code(),
        Some(0),
        "{}",
        output(&formatted_out)
    );
    let formatted = String::from_utf8_lossy(&formatted_out.stdout).into_owned();
    work.write_source(&project, &formatted);
    let after_fmt = report(Some(&pin));
    assert_eq!(after_fmt.status.code(), Some(0), "{}", output(&after_fmt));
    let after_fmt = document(&after_fmt);
    assert_eq!(
        axiom_kernel,
        declaration(&after_fmt, "ax")["kernel"],
        "formatting changed the approved axiom's checked declaration"
    );
    assert_eq!(
        use_kernel,
        declaration(&after_fmt, "uses_ax")["kernel"],
        "formatting changed the checked declaration that uses the axiom"
    );
    assert_eq!(
        use_dependencies,
        declaration(&after_fmt, "uses_ax")["depends_on_axioms"],
        "formatting changed the checked declaration's axiom dependency"
    );
    assert_eq!(
        before["axiom_digests"], after_fmt["axiom_digests"],
        "formatting changed the approved digest"
    );

    let same_source =
        std::fs::read_to_string(project.join("src/Lib.antt")).expect("formatted source");
    let changed_ops = OPS.replace("A ⊗ B = ⊥", "A ⊗ B = A");
    assert_ne!(
        changed_ops, OPS,
        "the dependency edit must change the operator body"
    );
    std::fs::write(project.join("src/Ops.antt"), changed_ops).expect("changed dependency");
    assert_eq!(
        std::fs::read_to_string(project.join("src/Lib.antt")).expect("source spelling"),
        same_source,
        "the axiom source spelling changed with its dependency"
    );

    let changed = report(Some(&pin));
    assert_eq!(changed.status.code(), Some(1), "{}", output(&changed));
    let changed = document(&changed);
    assert_eq!(changed["axioms"], serde_json::json!([AXIOM]));
    assert_eq!(changed["axioms_not_accepted"], serde_json::json!([AXIOM]));
    assert_ne!(
        changed["axiom_digests"][AXIOM],
        before["axiom_digests"][AXIOM]
    );
}

#[test]
fn nested_brackets_with_a_later_import_of_a_long_operator_are_checked() {
    let work = Work::new();
    let project = work.0.join("project");
    std::fs::write(project.join("antt-project.json"), r#"{"name":"p"}"#).expect("project config");
    std::fs::write(project.join("src/Lib.antt"), "pub mod Ops\npub mod Main\n")
        .expect("project root");
    std::fs::write(
        project.join("src/Ops.antt"),
        "pub data K : Type 0 where\n  k : K\npub -◌of : K → K\n- x of = x\n",
    )
    .expect("long operator module");

    let depth = 2_000;
    let expression = format!("{} y of u {}", "- ⟦ ".repeat(depth), " ⟧".repeat(depth));
    let source = format!(
        r#"data N : Type 0 where
  z : N
⟦◌⟧ : N → N
⟦ x ⟧ = x
infix 8 -◌
-◌ : N → N
- x = x
infixl 7 ◌of◌
◌of◌ : N → N → N
x of y = x
mod _ where
  go : N → N → N
  go y u = {expression}
  from p.Ops use -◌of
"#
    );
    std::fs::write(project.join("src/Main.antt"), source).expect("deep nested source");

    let out = Command::new(common::antt_program())
        .current_dir(&project)
        .env("ANTT_CACHE_DIR", work.0.join("cache"))
        .env_remove("ANTT_CACHE_DEBUG")
        .args(["check", "--no-cache", "src/Main.antt"])
        .output()
        .expect("antt runs");
    assert_eq!(
        out.status.code(),
        Some(0),
        "depth {depth}: {}",
        output(&out)
    );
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

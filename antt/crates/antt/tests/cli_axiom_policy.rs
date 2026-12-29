// SPDX-License-Identifier: Apache-2.0

//! Only an explicit development check can admit a user axiom by name.

mod common;

use std::path::PathBuf;
use std::process::{Command, Output};

const NAME: &str = "top.Use.given";

struct Work(PathBuf);

impl Work {
    fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("antt-cli-axiom-policy-{}-{id}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("top/src")).expect("project folder");
        std::fs::write(
            root.join("top/antt-project.json"),
            r#"{"name":"top","src":"src"}"#,
        )
        .expect("project file");
        std::fs::write(root.join("top/src/Lib.antt"), "pub mod Use\n").expect("root module");
        let work = Self(root);
        work.write_alias_body("Unit {0}");
        work
    }

    fn write_alias_body(&self, body: &str) {
        std::fs::write(
            self.0.join("top/src/Use.antt"),
            format!(
                "abbrev A : Type 0\nA = {body}\n\naxiom pub given : A\n\npub got : A\ngot = given\n"
            ),
        )
        .expect("source file");
    }

    fn write_project(&self, text: &str) {
        std::fs::write(self.0.join("top/antt-project.json"), text).expect("project file");
    }

    fn antt(&self, args: &[&str]) -> Output {
        Command::new(common::antt_program())
            .current_dir(&self.0)
            .env("ANTT_CACHE_DIR", self.0.join("cache"))
            .env_remove("ANTT_CACHE_DEBUG")
            .args(args)
            .output()
            .expect("antt runs")
    }
}

impl Drop for Work {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn document(out: &Output) -> serde_json::Value {
    serde_json::from_slice(&out.stdout).expect("JSON report")
}

fn warning(out: &Output) {
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(
        stderr.contains("--dev-axioms"),
        "missing development warning: {stderr}"
    );
}

fn pin(doc: &serde_json::Value) -> String {
    let digest = doc["axiom_digests"][NAME]
        .as_str()
        .expect("candidate statement digest");
    format!("{NAME}={digest}")
}

#[test]
fn name_only_cli_and_project_grants_need_development_mode_and_cannot_override_a_pin() {
    let work = Work::new();
    let file = "top/src/Use.antt";

    // A name alone is not an approval in strict check, report, or interface mode.
    let check = work.antt(&["check", "--allow-axioms", NAME, file]);
    assert_eq!(check.status.code(), Some(1), "{check:?}");
    assert!(String::from_utf8_lossy(&check.stderr).contains(NAME));

    let report = work.antt(&["report", "--no-cache", "--allow-axioms", NAME, file]);
    assert_eq!(report.status.code(), Some(1), "{report:?}");
    let rejected = document(&report);
    assert_eq!(rejected["verdict"], "rejected:user");
    assert_eq!(rejected["axioms_not_accepted"], serde_json::json!([NAME]));
    let reviewed_pin = pin(&rejected);

    let interface = work.antt(&["interface", "--allow-axioms", NAME, "top", "top-name.iantt"]);
    assert_eq!(interface.status.code(), Some(1), "{interface:?}");

    // Name-only admission is allowed only after an explicit development opt-in, with a warning.
    let dev_check = work.antt(&["check", "--dev-axioms", "--allow-axioms", NAME, file]);
    assert_eq!(dev_check.status.code(), Some(0), "{dev_check:?}");
    warning(&dev_check);

    let dev_report = work.antt(&[
        "report",
        "--no-cache",
        "--dev-axioms",
        "--allow-axioms",
        NAME,
        file,
    ]);
    assert_eq!(dev_report.status.code(), Some(0), "{dev_report:?}");
    warning(&dev_report);
    let dev_doc = document(&dev_report);
    assert_eq!(dev_doc["release_eligible"], false);

    let dev_interface = work.antt(&[
        "interface",
        "--dev-axioms",
        "--allow-axioms",
        NAME,
        "top",
        "top-dev.iantt",
    ]);
    assert_eq!(dev_interface.status.code(), Some(0), "{dev_interface:?}");
    warning(&dev_interface);

    // A real pin is accepted without development mode.
    let pinned = work.antt(&["check", "--allow-axioms", &reviewed_pin, file]);
    assert_eq!(pinned.status.code(), Some(0), "{pinned:?}");
    let pinned_report = work.antt(&[
        "report",
        "--no-cache",
        "--allow-axioms",
        &reviewed_pin,
        file,
    ]);
    assert_eq!(pinned_report.status.code(), Some(0), "{pinned_report:?}");
    let pinned_interface = work.antt(&[
        "interface",
        "--allow-axioms",
        &reviewed_pin,
        "top",
        "top-pin.iantt",
    ]);
    assert_eq!(
        pinned_interface.status.code(),
        Some(0),
        "{pinned_interface:?}"
    );

    // Keep the axiom name and type expression stable while changing the body of its type alias.
    work.write_alias_body("Unit {0} → Unit {0}");
    let strict_after_edit = work.antt(&["report", "--no-cache", "--allow-axioms", NAME, file]);
    assert_eq!(
        strict_after_edit.status.code(),
        Some(1),
        "{strict_after_edit:?}"
    );
    assert_eq!(
        document(&strict_after_edit)["axioms_not_accepted"],
        serde_json::json!([NAME])
    );

    let dev_after_edit = work.antt(&[
        "report",
        "--no-cache",
        "--dev-axioms",
        "--allow-axioms",
        NAME,
        file,
    ]);
    assert_eq!(dev_after_edit.status.code(), Some(0), "{dev_after_edit:?}");
    warning(&dev_after_edit);
    assert_eq!(document(&dev_after_edit)["release_eligible"], false);

    for development in [false, true] {
        for command in ["check", "report", "interface"] {
            let mut args: Vec<&str> = match command {
                "check" => vec!["check", "--allow-axioms", &reviewed_pin, file],
                "report" => vec![
                    "report",
                    "--no-cache",
                    "--allow-axioms",
                    &reviewed_pin,
                    file,
                ],
                "interface" => vec![
                    "interface",
                    "--allow-axioms",
                    &reviewed_pin,
                    "top",
                    "top-stale.iantt",
                ],
                _ => unreachable!(),
            };
            if development {
                args.insert(1, "--dev-axioms");
            }
            let out = work.antt(&args);
            assert_eq!(
                out.status.code(),
                Some(1),
                "{command}, dev={development}: {out:?}"
            );
            if command == "report" {
                assert_eq!(
                    document(&out)["axioms_not_accepted"],
                    serde_json::json!([NAME])
                );
                assert_ne!(pin(&document(&out)), reviewed_pin);
            } else {
                assert!(
                    String::from_utf8_lossy(&out.stderr).contains("pin mismatch"),
                    "{command}, dev={development}: {out:?}"
                );
            }
            if development {
                warning(&out);
            }
        }
    }

    // A project cannot relax a caller's old pin by adding the same bare name.
    work.write_project(r#"{"name":"top","src":"src","axioms":["top.Use.given"]}"#);
    let bare_project = work.antt(&["check", "top"]);
    assert_eq!(bare_project.status.code(), Some(1), "{bare_project:?}");
    let bare_project_report = work.antt(&["report", "--no-cache", "top"]);
    assert_eq!(
        bare_project_report.status.code(),
        Some(1),
        "{bare_project_report:?}"
    );
    assert_eq!(document(&bare_project_report)["verdict"], "rejected:user");
    let bare_project_interface = work.antt(&["interface", "top", "top-project.iantt"]);
    assert_eq!(
        bare_project_interface.status.code(),
        Some(1),
        "{bare_project_interface:?}"
    );

    let dev_project = work.antt(&["check", "--dev-axioms", "top"]);
    assert_eq!(dev_project.status.code(), Some(0), "{dev_project:?}");
    warning(&dev_project);
    let dev_project_report = work.antt(&["report", "--no-cache", "--dev-axioms", "top"]);
    assert_eq!(
        dev_project_report.status.code(),
        Some(0),
        "{dev_project_report:?}"
    );
    warning(&dev_project_report);
    assert_eq!(document(&dev_project_report)["release_eligible"], false);
    let dev_project_interface =
        work.antt(&["interface", "--dev-axioms", "top", "top-project-dev.iantt"]);
    assert_eq!(
        dev_project_interface.status.code(),
        Some(0),
        "{dev_project_interface:?}"
    );
    warning(&dev_project_interface);

    let constrained = work.antt(&[
        "check",
        "--dev-axioms",
        "--allow-axioms",
        &reviewed_pin,
        "top",
    ]);
    assert_eq!(constrained.status.code(), Some(1), "{constrained:?}");
    assert!(String::from_utf8_lossy(&constrained.stderr).contains("pin mismatch"));
}

#[test]
fn each_builtin_axiom_is_admitted_only_when_its_name_is_explicit() {
    let work = Work::new();
    let file = "top/src/Use.antt";
    std::fs::write(
        work.0.join("top/src/Use.antt"),
        include_str!("../../../fixtures/surface/accept/axioms/TheBuiltInAxioms.antt"),
    )
    .expect("built-in axiom source");

    let unnamed = work.antt(&["check", file]);
    assert_eq!(unnamed.status.code(), Some(1), "{unnamed:?}");
    let lem_only = work.antt(&["check", "--allow-axioms", "Prim.Axiom.lem", file]);
    assert_eq!(lem_only.status.code(), Some(1), "{lem_only:?}");
    assert!(String::from_utf8_lossy(&lem_only.stderr).contains("Prim.Axiom.ac"));
    let ac_only = work.antt(&["check", "--allow-axioms", "Prim.Axiom.ac", file]);
    assert_eq!(ac_only.status.code(), Some(1), "{ac_only:?}");
    assert!(String::from_utf8_lossy(&ac_only.stderr).contains("Prim.Axiom.lem"));

    let both = "Prim.Axiom.ac,Prim.Axiom.lem";
    let checked = work.antt(&["check", "--allow-axioms", both, file]);
    assert_eq!(checked.status.code(), Some(0), "{checked:?}");
    let report = work.antt(&["report", "--no-cache", "--allow-axioms", both, file]);
    assert_eq!(report.status.code(), Some(0), "{report:?}");
    let doc = document(&report);
    assert_eq!(
        doc["axioms"],
        serde_json::json!(["Prim.Axiom.ac", "Prim.Axiom.lem"])
    );
    let interface = work.antt(&[
        "interface",
        "--allow-axioms",
        both,
        "top",
        "top-builtins.iantt",
    ]);
    assert_eq!(interface.status.code(), Some(0), "{interface:?}");
}

#[test]
fn the_example_project_keeps_its_approvals_and_its_intended_refusal() {
    let work = Work::new();
    let project =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/surface/libraries/axioms");
    let file = project.join("dependent-src/App.antt");
    let project = project.to_str().unwrap();
    let accepted = work.antt(&["report", file.to_str().unwrap()]);
    assert!(accepted.status.success(), "{accepted:?}");
    assert_eq!(
        document(&accepted)["axioms"],
        serde_json::json!(["axioms.Given.given", "onaxioms.App.own"])
    );

    // Checking the project also checks the mounted library. Its project
    // file can need more approvals than the one consumer above.
    for flags in [
        &["report", "--no-cache", project][..],
        &["report", "-j", "1", project][..],
        &["report", "-j", "2", project][..],
    ] {
        let out = work.antt(flags);
        assert_eq!(out.status.code(), Some(1), "{out:?}");
        let report = document(&out);
        assert!(report.get("axioms_not_accepted").is_none(), "{report}");
        let refused: Vec<_> = report["modules"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["verdict"] == "rejected:user")
            .collect();
        assert_eq!(refused.len(), 1);
        assert_eq!(refused[0]["name"], "onaxioms.UnfoldsTheAxiom");
        assert_eq!(
            refused[0]["declaration_reports"][0]["errors"][0]["matter"]["code"],
            "cannot-be-unfolded-here"
        );
    }
}

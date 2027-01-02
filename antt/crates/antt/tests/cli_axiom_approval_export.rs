// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! A statement that changes under an approved name needs a fresh review.

mod common;

use std::path::PathBuf;
use std::process::{Command, Output};

struct Work(PathBuf);

impl Work {
    fn new(case: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "antt-cli-axiom-digest-{case}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("top/src")).expect("project folder");
        std::fs::write(
            root.join("top/antt-project.json"),
            r#"{"name":"top","src":"src","axioms":["top.Use.given"]}"#,
        )
        .expect("project file");
        std::fs::write(root.join("top/src/Lib.antt"), "pub mod Use\n").expect("root module");
        let work = Self(root);
        work.write_axiom_source("Unit {0}");
        work
    }

    fn write_axiom_source(&self, body: &str) {
        std::fs::write(
            self.0.join("top/src/Use.antt"),
            format!(
                "abbrev A : Type 0\nA = {body}\n\naxiom pub given : A\n\npub got : A\ngot = given\n"
            ),
        )
        .expect("source file");
    }

    fn write(&self, path: &str, body: &str) {
        std::fs::write(self.0.join(path), body).expect("project input");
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

fn digest<'a>(doc: &'a serde_json::Value, name: &str) -> &'a str {
    doc["axiom_digests"][name]
        .as_str()
        .expect("exported sha256 digest")
}

#[test]
fn report_exports_a_digest_and_a_stale_pin_fails_after_a_dependency_edit() {
    let work = Work::new("export");
    let file = "top/src/Use.antt";

    // Read the statement directly from the project sources.
    let project_only = work.antt(&["report", "--no-cache", "--dev-axioms", file]);
    assert_eq!(project_only.status.code(), Some(0));
    let first = document(&project_only);
    let old = digest(&first, "top.Use.given").to_owned();
    let before = &first["axiom_statements"]["top.Use.given"];
    assert_eq!(before["complete"], true);
    assert_eq!(before["domain"], "antt-axiom-v3");
    assert!(
        before["statement_hash"]
            .as_str()
            .is_some_and(|s| s.len() == 64)
    );
    assert!(
        before["canonical_type"]
            .as_str()
            .is_some_and(|ty| !ty.is_empty())
    );
    for key in ["native_extensions", "plugins"] {
        assert!(before["profile"][key].is_array(), "{key}");
    }
    fn definition(doc: &serde_json::Value) -> &serde_json::Value {
        let terms = doc["axiom_statements"]["top.Use.given"]["items"]
            .as_array()
            .expect("checked terms");
        let names = terms
            .iter()
            .map(|it| it["name"].as_str().expect("qualified name"))
            .collect::<Vec<_>>();
        assert!(names.windows(2).all(|pair| pair[0] < pair[1]), "{names:?}");
        assert!(names.contains(&"top.Use.given"), "{names:?}");
        let item = terms
            .iter()
            .find(|it| it["name"] == "top.Use.A")
            .expect("the definition behind the type");
        assert_eq!(item["kind"], "definition");
        let kernel = doc["declarations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|decl| &decl["kernel"])
            .find(|it| it["name"] == "top.Use.A")
            .expect("the checked definition");
        let hashes = item["content_hashes"].as_array().expect("content hashes");
        assert_eq!(hashes.len(), 2);
        assert!(
            hashes
                .iter()
                .all(|v| v.as_str().is_some_and(|s| s.len() == 64))
        );
        assert_eq!(hashes[0], kernel["interface_hash"]);
        assert_eq!(hashes[1], kernel["body_hash"]);
        item
    }
    assert_eq!(first["axioms"], serde_json::json!(["top.Use.given"]));

    // An explicitly named approval exports a candidate digest. The pin is a
    // later, separate command argument, so the expected value is independent.
    let named = work.antt(&[
        "report",
        "--no-cache",
        "--dev-axioms",
        "--allow-axioms",
        "top.Use.given",
        file,
    ]);
    assert_eq!(
        named.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&named.stderr)
    );
    assert_eq!(digest(&document(&named), "top.Use.given"), old);

    let pin = format!("top.Use.given={old}");
    let pinned = work.antt(&["report", "--no-cache", "--allow-axioms", &pin, file]);
    assert_eq!(
        pinned.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&pinned.stderr)
    );
    assert_eq!(digest(&document(&pinned), "top.Use.given"), old);
    assert_eq!(
        &document(&pinned)["axiom_statements"]["top.Use.given"],
        before
    );

    // Keep the axiom declaration's name and type expression unchanged while
    // changing the body of the definition it references.
    work.write_axiom_source("⊥");
    let stale = work.antt(&["report", "--no-cache", "--allow-axioms", &pin, file]);
    assert_eq!(
        stale.status.code(),
        Some(1),
        "{}",
        String::from_utf8_lossy(&stale.stderr)
    );
    let stale_doc = document(&stale);
    assert_eq!(stale_doc["axioms"], serde_json::json!(["top.Use.given"]));
    assert_ne!(digest(&stale_doc, "top.Use.given"), old);
    let after = &stale_doc["axiom_statements"]["top.Use.given"];
    assert_eq!(before["canonical_type"], after["canonical_type"]);
    assert_eq!(before["statement_hash"], after["statement_hash"]);
    let a = definition(&first);
    let b = definition(&stale_doc);
    assert_ne!(a["term"], b["term"]);
    assert_eq!(a["content_hashes"][0], b["content_hashes"][0]);
    assert_ne!(a["content_hashes"][1], b["content_hashes"][1]);
    assert!(
        stale_doc["axioms_not_accepted"]
            .as_array()
            .is_some_and(|xs| xs.iter().any(|x| x == "top.Use.given"))
    );

    let reviewed = work.antt(&[
        "report",
        "--no-cache",
        "--dev-axioms",
        "--allow-axioms",
        "top.Use.given",
        file,
    ]);
    assert_eq!(
        reviewed.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&reviewed.stderr)
    );
    assert_ne!(digest(&document(&reviewed), "top.Use.given"), old);
}

#[test]
fn the_pin_uses_checked_terms_across_changes_to_binders_and_local_ids() {
    let work = Work::new("structural");
    let file = "top/src/Use.antt";
    let axiom = "top.Use.given";
    work.write(file, "axiom pub given : (X : Type 0) → X → X\n");
    let first = work.antt(&["report", "--no-cache", file]);
    assert_eq!(
        first.status.code(),
        Some(1),
        "{}",
        String::from_utf8_lossy(&first.stderr)
    );
    let before = document(&first);
    assert_eq!(before["axioms_not_accepted"], serde_json::json!([axiom]));
    let pin = format!("{axiom}={}", digest(&before, axiom));
    let check = |text| {
        work.write(file, text);
        work.antt(&["report", "--no-cache", "--allow-axioms", &pin, file])
    };
    let moved =
        check("pub Other : Type 1\nOther = Type 0\naxiom pub given : (Y : Type 0) → Y → Y\n");
    assert!(
        moved.status.success(),
        "{}",
        String::from_utf8_lossy(&moved.stderr)
    );
    let same = document(&moved);
    let old = &before["axiom_statements"][axiom]["statement_hash"];
    assert_eq!(*old, same["axiom_statements"][axiom]["statement_hash"]);
    assert_eq!(digest(&before, axiom), digest(&same, axiom));

    let refused = check("axiom pub given : (Y : Type 0) → Y → Y → Y\n");
    assert_eq!(refused.status.code(), Some(1));
    let changed = document(&refused);
    assert_ne!(*old, changed["axiom_statements"][axiom]["statement_hash"]);
    assert_ne!(digest(&before, axiom), digest(&changed, axiom));
    assert_eq!(changed["axioms_not_accepted"], serde_json::json!([axiom]));
}

#[test]
fn a_pin_survives_cache_reuse_and_an_importer_edit_but_not_a_dependency_change() {
    let work = Work::new("pins");
    work.write("top/antt-project.json", r#"{"name":"top","src":"src"}"#);
    work.write("top/src/Lib.antt", "pub mod Low\npub mod Use\n");
    work.write(
        "top/src/Low.antt",
        "pub T : Type 1\nT = Type 0\naxiom pub a : T\n",
    );
    let first = "from top.Low use T, a\npub seen : T\nseen = a\n";
    work.write("top/src/Use.antt", first);

    let review = work.antt(&[
        "report",
        "--no-cache",
        "--allow-axioms",
        "top.Low.a",
        "top/src/Low.antt",
    ]);
    assert_eq!(
        review.status.code(),
        Some(1),
        "{}",
        String::from_utf8_lossy(&review.stderr)
    );
    let unapproved = document(&review);
    assert_eq!(
        unapproved["axioms_not_accepted"],
        serde_json::json!(["top.Low.a"])
    );
    let pin = format!("top.Low.a={}", digest(&unapproved, "top.Low.a"));
    let check = |args: &[&str], code| {
        let out = work.antt(args);
        assert_eq!(out.status.code(), Some(code), "{args:?}: {out:?}");
        if code == 1 {
            let text = String::from_utf8_lossy(&out.stderr);
            assert!(text.contains("top.Low.a"), "{text}");
        }
        out
    };

    let project = ["check", "-j", "1", "--allow-axioms", &pin, "top"];
    check(&project, 0);
    check(&project, 0);
    work.write(
        "top/src/Use.antt",
        &format!("{first}\npub also : T\nalso = a\n"),
    );
    check(&project, 0);
    check(&["check", "--allow-axioms", &pin, "top/src/Use.antt"], 0);

    let wrong = format!("top.Low.a=sha256:{}", "0".repeat(64));
    let mismatch = check(&["check", "--allow-axioms", &wrong, "top"], 1);
    assert!(
        String::from_utf8_lossy(&mismatch.stderr).contains("pin mismatch"),
        "{}",
        String::from_utf8_lossy(&mismatch.stderr)
    );

    work.write(
        "top/antt-project.json",
        &format!(r#"{{"name":"top","src":"src","axioms":["{pin}"]}}"#),
    );
    check(&["check", "top"], 0);
    check(&["check", "top/src/Use.antt"], 0);

    work.write(
        "top/src/Low.antt",
        "pub T : Type 1\nT = Type 0 → Type 0\naxiom pub a : T\n",
    );
    check(&["check", "top"], 1);
    check(&["check", "--no-cache", "top"], 1);
    let stale = work.antt(&["report", "--no-cache", "top/src/Low.antt"]);
    assert_eq!(stale.status.code(), Some(1), "{stale:?}");
    work.write("top/antt-project.json", r#"{"name":"top","src":"src"}"#);
    let changed = work.antt(&[
        "report",
        "--no-cache",
        "--allow-axioms",
        "top.Low.a",
        "top/src/Low.antt",
    ]);
    assert_eq!(changed.status.code(), Some(1), "{changed:?}");
    assert_eq!(
        document(&changed)["axioms_not_accepted"],
        serde_json::json!(["top.Low.a"])
    );
    assert_eq!(
        digest(&document(&stale), "top.Low.a"),
        digest(&document(&changed), "top.Low.a")
    );
    assert_ne!(
        digest(&document(&changed), "top.Low.a"),
        &pin["top.Low.a=".len()..]
    );
}

/// Check an approval exported earlier, then change one input without renaming the axiom.
fn changed_statement(case: &str, first: &str, second: &str, names: &[&str], changed: &[&str]) {
    let work = Work::new(case);
    let path = "top/src/Use.antt";
    work.write("top/antt-project.json", r#"{"name":"top","src":"src"}"#);
    work.write(path, first);
    let run = |approval: &str, want, cold| {
        let mut args = vec!["report", "--allow-axioms", approval, path];
        if !approval.contains('=') {
            args.insert(1, "--dev-axioms");
        }
        if cold {
            args.insert(1, "--no-cache");
        }
        let out = work.antt(&args);
        assert_eq!(out.status.code(), Some(want), "{args:?}: {out:?}");
        document(&out)
    };
    let roots = names
        .iter()
        .map(|name| format!("top.Use.{name}"))
        .collect::<Vec<_>>();
    let reviewed = run(&roots.join(","), 0, true);
    let pins = roots
        .iter()
        .map(|name| format!("{name}={}", digest(&reviewed, name)))
        .collect::<Vec<_>>()
        .join(",");
    for _ in 0..2 {
        let accepted = run(&pins, 0, false);
        assert_eq!(accepted["axiom_digests"], reviewed["axiom_digests"]);
    }

    work.write(path, second);
    let fresh = run(&pins, 1, true);
    let reuse = run(&pins, 1, false);
    assert_eq!(fresh["axiom_digests"], reuse["axiom_digests"]);
    let refused = changed
        .iter()
        .map(|name| format!("top.Use.{name}"))
        .collect::<Vec<_>>();
    for report in [&fresh, &reuse] {
        assert_eq!(report["axioms_not_accepted"], serde_json::json!(&refused));
        for name in &roots {
            assert_eq!(
                digest(report, name) != digest(&reviewed, name),
                refused.contains(name),
                "{name}"
            );
        }
    }
}

const INSTANCE_CLASS: &str = "pub data N : Type 0 where\n  z : N\n  s : N → N\n\n\
    pub record C (A : Type 0) : Type 0 where\n  pub tag : N\n\n\
    abbrev pub tag : (A : Type 0) ⦃c : C A⦄ → N\ntag A ⦃c⦄ = c.tag\n\n";

#[test]
fn a_reviewed_axiom_identity_changes_with_a_transitive_type_dependency_body() {
    let source = |t: &str| format!("T : Type 1\nT = {t}\n\nU : Type 1\nU = T\n\naxiom a : U\n");
    changed_statement(
        "transitive",
        &source("Type 0"),
        &source("Type 0 → Type 0"),
        &["a"],
        &["a"],
    );
}

#[test]
fn a_reviewed_axiom_identity_tracks_inferred_instances_and_nested_type_aliases() {
    let source = |choice: &str| {
        format!(
            "{INSTANCE_CLASS}\
        instance abbrev selected : C N\nselected = record {{ tag = {choice} }}\n\n\
        U : Type 0\nU = Id _ (tag N) z\n\n\
        axiom direct : Id _ (tag N) z\n\naxiom nested : U\n"
        )
    };
    let names = ["direct", "nested"];
    changed_statement("inference", &source("z"), &source("s z"), &names, &names);
}

#[test]
fn a_reviewed_axiom_identity_tracks_tactic_output_in_a_statement() {
    let source = |choice: &str| {
        format!(
            "data N : Type 0 where\n  z : N\n\n\
        axiom p : Id N z z\n\naxiom q : Id N z z\n\n\
        T : Id N z z → Type 0\nT _ = N\n\naxiom searched : T (search {choice})\n"
        )
    };
    changed_statement(
        "tactic",
        &source("p"),
        &source("q"),
        &["p", "q", "searched"],
        &["searched"],
    );
}

fn import_order(case: &str, with_instance: bool) {
    let work = Work::new(case);
    work.write("top/antt-project.json", r#"{"name":"top","src":"src"}"#);
    work.write("top/src/Lib.antt", "pub mod Up\npub mod Mid\npub mod Use\n");
    let up = format!(
        "{INSTANCE_CLASS}\
        instance abbrev pub up : C N\nup = record {{ tag = z }}\n\n\
        instance abbrev pub down : C N\ndown = record {{ tag = s z }}\n\n"
    );
    work.write("top/src/Up.antt", &up);
    work.write("top/src/Mid.antt", "pub T : Type 1\nT = Type 0\n");
    let source = |reversed: bool, selected: &str| {
        let base = format!("from top.Up use N, z, tag, {selected}\n");
        let extra = "from top.Mid use T\n";
        let header = if reversed {
            format!("{extra}{base}")
        } else {
            format!("{base}{extra}")
        };
        format!("{header}\naxiom pub given : Id N (tag N) z\n")
    };
    let report = |jobs: &str, name: &str, status| {
        let mut args = vec!["report", "-j", jobs, "--allow-axioms", name, "top"];
        if !name.contains('=') {
            args.insert(1, "--dev-axioms");
        }
        let out = work.antt(&args);
        assert_eq!(out.status.code(), Some(status), "{out:?}");
        document(&out)
    };
    let name = "top.Use.given";
    work.write("top/src/Use.antt", &source(false, "up"));
    let first = report("1", name, 0);
    let pin = format!("{name}={}", digest(&first, name));
    work.write("top/src/Use.antt", &source(true, "up"));
    for jobs in ["2", "1"] {
        assert_eq!(
            report(jobs, &pin, 0)["axiom_digests"],
            first["axiom_digests"]
        );
    }
    if with_instance {
        work.write("top/src/Use.antt", &source(true, "down"));
        let changed = report("2", &pin, 1);
        assert_eq!(changed["axioms_not_accepted"], serde_json::json!([name]));
        assert_ne!(digest(&changed, name), digest(&first, name));
    }
}

#[test]
fn a_reviewed_axiom_identity_is_stable_across_import_order() {
    import_order("order", false);
}

#[test]
fn a_reviewed_axiom_identity_tracks_the_imported_instance() {
    import_order("instance", true);
}

#[test]
fn the_approved_member_keeps_its_identity_when_the_formatter_moves_the_imports() {
    const FILE: &str = "top/src/Use.antt";
    const GIVEN: &str = "top.Use.given";
    let work = Work::new("covered-operator");
    work.write("top/antt-project.json", r#"{"name":"top","src":"src"}"#);
    work.write(
        "top/src/Lib.antt",
        "pub mod Base\npub mod M\npub mod T\npub mod Use\n",
    );
    work.write(
        "top/src/Base.antt",
        "pub data N : Type 0 where\n  z : N\n  s : N → N\n",
    );
    work.write(
        "top/src/M.antt",
        "from top.Base use N, s\ninfixl 6 ◌+◌\nabbrev pub ◌+◌ : N → N → N\n◌+◌ x y = s y\n",
    );
    work.write(
        "top/src/T.antt",
        "from top.Base use N\npub record M : Type 0 where\n  pub ◌+◌ : N → N → N\n",
    );
    let original = "use top.M\nfrom top.T use M\nfrom top.Base use N, z\n\naxiom pub given : (m : M) → Path N (M.◌+◌ m z z) z\n";
    work.write(FILE, original);
    let review = work.antt(&["report", "--no-cache", FILE]);
    assert_eq!(review.status.code(), Some(1));
    let pin = format!("{GIVEN}={}", digest(&document(&review), GIVEN));
    let approved = || work.antt(&["report", "--no-cache", "--allow-axioms", &pin, FILE]);
    let read = || {
        let report = approved();
        assert_eq!(report.status.code(), Some(0), "{report:?}");
        let doc = document(&report);
        assert_eq!(doc["axioms"], serde_json::json!([GIVEN]));
        assert_eq!(doc["axiom_statements"][GIVEN]["complete"], true);
        doc
    };
    let before = read();
    let fmt = work.antt(&["fmt", "--stdout", FILE]);
    assert_eq!(fmt.status.code(), Some(0));
    let formatted = String::from_utf8(fmt.stdout).expect("formatted source");
    assert_ne!(formatted, original);
    work.write(FILE, &formatted);
    let after = read();
    assert_eq!(before["axiom_digests"], after["axiom_digests"]);
    assert_eq!(before["axiom_statements"], after["axiom_statements"]);

    // Infix notation would call the module function, which returns the successor.
    let infix = formatted.replace("M.◌+◌ m z z", "z M.+ z");
    assert_ne!(infix, formatted);
    work.write(FILE, &infix);
    let refusal = approved();
    assert_eq!(refusal.status.code(), Some(1));
    let refusal_doc = document(&refusal);
    let said = String::from_utf8(refusal.stdout).expect("report");
    let has_member_diagnostic = said.contains("`M.◌+◌` is a member of `M`")
        && said.contains("covers the module's `◌+◌`")
        && said.contains("write `M.◌+◌` prefix for the member");
    if !has_member_diagnostic {
        assert_eq!(
            refusal_doc["axioms_not_accepted"],
            serde_json::json!([GIVEN])
        );
        assert_ne!(digest(&refusal_doc, GIVEN), digest(&before, GIVEN));
    }
}

#[test]
fn a_native_profile_pin_tracks_the_type_body_across_projects_limits_and_jobs() {
    const NAME: &str = "top.Low.given";
    let work = Work::new("native-profile");
    work.write("top/src/Lib.antt", "pub mod Low\npub mod Use\n");
    work.write(
        "top/src/Use.antt",
        "from top.Low use A, given\n\npub seen : A\nseen = given\n",
    );
    let lower = |value| {
        work.write(
            "top/src/Low.antt",
            &format!(
                "from Prim.Native.Nat use ℕ, ◌+◌\n\nabbrev pub A : Type 0\nA = Id ℕ (1 + 1) {value}\n\naxiom pub given : A\n"
            ),
        );
    };
    let check = |project: bool, jobs: &str, allowed: &str, status| {
        let mut args = vec![
            "report",
            "--no-cache",
            "-j",
            jobs,
            "--allow-axioms",
            allowed,
        ];
        if !allowed.contains('=') {
            args.insert(1, "--dev-axioms");
        }
        let config = if project {
            r#"{"name":"top","native-extensions":["nat"]}"#
        } else {
            args.extend(["--allow-native-ext", "nat"]);
            r#"{"name":"top"}"#
        };
        work.write("top/antt-project.json", config);
        if jobs == "4" {
            args.extend(["--step-limit", "100000000", "--memory-limit", "1GiB"]);
        }
        args.push("top");
        let out = work.antt(&args);
        let doc = document(&out);
        assert_eq!(out.status.code(), Some(status), "{args:?}: {doc}");
        if jobs == "4" {
            assert_eq!(doc["limits"]["steps"], 100_000_000);
            assert_eq!(doc["limits"]["memory_bytes"], 1_u64 << 30);
        }
        let statement = &doc["axiom_statements"][NAME];
        assert_eq!(statement["complete"], true);
        assert_eq!(
            statement["profile"]["native_extensions"],
            serde_json::json!(["nat"])
        );
        doc
    };

    lower(2);
    let review = check(false, "2", NAME, 0);
    let approved = digest(&review, NAME);
    let pin = format!("{NAME}={approved}");
    for project in [false, true] {
        for jobs in ["2", "4"] {
            let same = check(project, jobs, &pin, 0);
            assert_eq!(digest(&same, NAME), approved);
            assert_eq!(same["axiom_statements"], review["axiom_statements"]);
        }
    }

    // The axiom still names A. Only the body of A changes.
    lower(3);
    let direct = check(false, "2", &pin, 1);
    let linked = check(true, "4", &pin, 1);
    for changed in [&direct, &linked] {
        assert_eq!(changed["axioms_not_accepted"], serde_json::json!([NAME]));
        assert_ne!(digest(changed, NAME), approved);
        let old = &review["axiom_statements"][NAME];
        let new = &changed["axiom_statements"][NAME];
        assert_eq!(old["canonical_type"], new["canonical_type"]);
        assert_ne!(old["items"], new["items"]);
    }
    assert_eq!(digest(&direct, NAME), digest(&linked, NAME));
    let refreshed = format!("{NAME}={}", digest(&linked, NAME));
    check(true, "4", &refreshed, 0);
}

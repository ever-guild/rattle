// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! antt finds an axiom behind an interface, though that leaves out the proof that uses it. A description
//! says what the axiom states, however it is spelled.

use antt_facade::Files;
use antt_facade::Path;
use antt_facade::Project;

const LEM: &str = "Prim.Axiom.lem";

// The statements below use Rattle's native profile with char, nat and string.
const BOTTOM: &str = "Added.it=sha256:be0037ad891f3f10b521ac02d8a6e5e956d33648b1fd435eb5383cb463b27446";
const OPERATOR: &str = "Added.it=sha256:e0c85928e65f744913ff9dcece8da0e0321d4b86fdbc3635acf5d53415b27f6d";
const OTHER: &str = "Added.other=sha256:1345f7cc9b4ef54aa9bb30850f357007fc67926f881986e0ef2ea95d06ba09ed";
const PARAMETER: &str = "Added.it=sha256:f16e8145a84c2d596e0f02cbd73941b1ae8612fad2f9dda809bb155b7d9d2862";
const LAYER: &str = "Added.Above.it=sha256:c13a6b1da8d5dbc325e8476db62b03313dd4b9fda1a2fbe342671ec118c37d5f";

// A consumer registers User as a plugin. Its profile has a separate pin.
const USER: &str = "Added.Above.it=sha256:3af9e81012b95cbd55df49ea84bb21ce59bc4c8b3f3198707e02cb5a66b61c85";

/// Checks a library of one file. With no interface below it, it gives its own.
fn check(name: &str, text: &str, below: Option<&[u8]>, axioms: &[&str]) -> Result<Vec<u8>, String> {
    let (mut project, mut path, mut files) = <(Project, Path, Files)>::default();
    path.push(name);
    files.add("Lib.antt", text, 0);

    match below {
        Some(interface) => project.add_interface(interface),
        None => project.export(&path),
    }
    project.add_files(&path, files);
    axioms.iter().for_each(|it| project.accept_axiom(it));

    let cache = std::env::temp_dir().join(format!("antt-axioms-{}-{name}", std::process::id()));
    let report = antt_facade::check(project, cache.to_str().unwrap(), 2);
    if report.is_accepted() {
        return Ok(report.interface().to_vec());
    }
    Err(report.error(0).message().to_string())
}

#[test]
fn the_last_check_has_to_accept_an_opaque_proofs_axiom() {
    let first = "pub from Prim.Axiom use Lem\nfrom Prim.Axiom use lem\npub it : Lem {0}\nit = lem\n";
    let interface = check("First", first, None, &[LEM]).unwrap();

    let last = "from First use Lem, it\npub again : Lem {0}\nagain = it\n";
    check("Last", last, Some(&interface), &[LEM]).unwrap();
    for others in [&[][..], &["Prim.Axiom.ac"]] {
        let error = check("Last", last, Some(&interface), others).unwrap_err();
        assert!(error.contains(LEM), "{error}");
    }
}

#[test]
fn an_accepted_axiom_admits_nothing_else() {
    for (text, axiom, expected) in [
        ("pub it : ⊥\nit = ?\n", LEM, "this hole"),
        ("axiom pub lem : ⊥\n", LEM, "rests on the axiom `Own.lem`"),
        ("axiom pub lem : ⊥\n", "Own.lem", "declares no axiom"),
    ] {
        let error = check("Own", text, None, &[axiom]).unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}

/// A project that accepts the axiom, with a library `Added` of these files.
fn with_library(test: &str, files: &[(&str, &str)], axiom: &str) -> (Project, String) {
    let folder = std::env::temp_dir().join(format!("antt-axioms-{}-{test}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    for (name, text) in files {
        std::fs::write(folder.join(name), text).unwrap();
    }

    let mut project = Project::default();
    project.add_folder("Added", folder.to_str().unwrap());
    project.accept_axiom(axiom);
    (project, format!("{}.cache", folder.display()))
}

/// Checks all of `Added`, as the logic step does, and gives that check's folder.
fn check_whole(test: &str, files: &[(&str, &str)], axioms: &[&str]) -> String {
    let (mut project, cache) = with_library(test, files, LEM);
    axioms.iter().for_each(|it| project.accept_axiom(it));
    project.check_whole("Added");

    let checked = format!("{cache}.checked");
    _ = antt_facade::check(project, &checked, 2);
    checked
}

fn statement(test: &str, text: &str, axiom: &str, pins: &[&str]) -> Result<String, String> {
    let files = [("Lib.antt", text)];
    let checked = check_whole(test, &files, pins);
    let (mut project, cache) = with_library(test, &files, axiom);

    // A library with an error has no such folder.
    if std::fs::exists(format!("{checked}/link-records")).unwrap() {
        project.add_cache(&checked);
    }
    let report = project.describe_axioms(&cache, 2);
    if !report.is_accepted() {
        return Err(report.error(0).message().to_string());
    }

    let descriptions = report.axioms();
    let (heading, statement) = descriptions.get(0).split_once('\n').unwrap();
    assert!(heading.starts_with(&format!("axiom {axiom}, in ")));
    Ok(statement.trim().to_string())
}

#[test]
fn a_statement_shows_whose_operator_it_has() {
    let text = "from Prim.Native.Nat use ℕ
infix 4 ◌<◌
abbrev ◌<◌ : ℕ → ℕ → Type 0
a < b = ⊥
axiom pub it : 1 < 2
axiom pub other : ⊥
";
    assert_eq!(
        statement("operator", text, "Added.it", &[OPERATOR, OTHER]).unwrap(),
        r#"axiom "Added.it" : "Added.◌<◌" (\nat 1) (\nat 2)"#
    );
}

#[test]
fn a_statement_has_its_modules_parameters() {
    let text = "mod _ {Unit : Type 0} where\n  axiom pub it : Unit\n";
    assert_eq!(
        statement("parameters", text, "Added.it", &[PARAMETER]).unwrap(),
        r#"axiom "Added.it" : (Unit : Type 0) → Unit"#
    );
}

#[test]
fn says_why_an_axiom_has_no_statement() {
    for (text, axiom, expected) in [
        (
            "pub it : Type 1\nit = Type 0\n",
            "Added.it",
            "declares no axiom",
        ),
        ("axiom pub it : ⊥\n", "Prim.Axiom.Lem", "declares no axiom"),
        ("axiom pub it : ⊥\n", "Missing.it", "declares no axiom"),
        ("axiom pub it : ⊥\nother : (\n", "Added.it", "in `Added`"),
    ] {
        let test = format!("missing-{}-{axiom}", text.len());
        let error = statement(&test, text, axiom, &[BOTTOM]).unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn a_check_reports_a_syntax_error_beside_an_axiom() {
    let files = [("Lib.antt", "axiom pub it : ⊥\nother : (\n")];
    let (mut project, cache) = with_library("syntax", &files, BOTTOM);
    project.check_whole("Added");

    let error = antt_facade::check(project, &cache, 2).error(0);
    assert!(error.message().starts_with("in `Added`"), "{error:?}");
}

const LAYERED: [(&str, &str); 3] = [
    ("Lib.antt", "pub mod Below\npub mod Above\n"),
    ("Below.antt", "abbrev pub T : Type 0\nT = Unit {0}\n"),
    ("Above.antt", "from Added.Below use T\naxiom pub it : T\n"),
];

#[test]
fn the_caller_must_supply_a_reviewed_statement() {
    let files = [("Lib.antt", "axiom pub it : ⊥\n")];
    for (test, first, second, expected) in [
        ("bare-name", "Added.it", None, "needs a reviewed pin"),
        ("malformed", "Added.it=sha256:bad", None, "invalid SHA-256 digest"),
        ("mixed", BOTTOM, Some("Added.it"), "mixed name and pin"),
        ("mixed-reverse", "Added.it", Some(BOTTOM), "mixed name and pin"),
    ] {
        let (mut project, cache) = with_library(test, &files, first);
        if let Some(other) = second {
            project.accept_axiom(other);
        }
        project.check_whole("Added");
        let error = antt_facade::check(project, &cache, 2).error(0);
        assert!(error.message().contains("Added.it"), "{error:?}");
        assert!(error.message().contains(expected), "{error:?}");
    }
}

#[test]
fn one_of_the_explicit_pins_must_match() {
    let files = [("Lib.antt", "axiom pub it : ⊥\n")];
    for (test, second, accepted) in [
        ("other-profile", PARAMETER, false),
        ("same-pin", OPERATOR, false),
        ("approved", BOTTOM, true),
    ] {
        let (mut project, cache) = with_library(test, &files, OPERATOR);
        project.accept_axiom(second);
        project.check_whole("Added");
        let report = antt_facade::check(project, &cache, 2);
        assert_eq!(report.is_accepted(), accepted, "{test}");
        if !accepted {
            assert!(report.error(0).message().contains("No approved pin matches"));
        }
    }
}

#[test]
fn a_pin_covers_the_statement_and_the_definition_it_uses() {
    let mut statement = LAYERED;
    statement[2].1 = "from Added.Below use T\naxiom pub it : ⊥\n";
    let mut definition = LAYERED;
    definition[1].1 = "abbrev pub T : Type 0\nT = ⊥\n";
    for (test, changed) in [("statement", &statement), ("definition", &definition)] {
        for files in [&LAYERED, &LAYERED, changed, changed, &LAYERED] {
            let (mut project, cache) = with_library(test, files, LAYER);
            project.accept_axiom(LAYER);
            project.check_whole("Added");
            let report = antt_facade::check(project, &cache, 2);
            if files == &LAYERED {
                assert!(report.is_accepted(), "{:?}", report.error(0));
            } else {
                assert!(!report.is_accepted(), "{test}");
                let error = report.error(0);
                assert!(error.message().contains("Added.Above.it"), "{error:?}");
            }
        }
    }
}

/// The errors of a check that uses `Added.Above.it`, and of its description.
fn errors_over(test: &str, checked: Option<&str>) -> [Option<String>; 2] {
    errors_with_pin(test, checked, USER)
}

fn errors_with_pin(test: &str, checked: Option<&str>, pin: &str) -> [Option<String>; 2] {
    let project = |pin| {
        let (mut project, cache) = with_library(test, &LAYERED, pin);
        checked.iter().for_each(|it| project.add_cache(it));
        (project, cache)
    };

    let ((mut using, cache), (describing, _)) = (project(pin), project(LAYER));
    let (mut path, mut files) = <(Path, Files)>::default();
    path.push("User");
    files.add("Lib.antt", "from Added.Above use it\nfrom Added.Below use T\npub again : T\nagain = it\n", 0);
    using.add_files(&path, files);
    using.export(&path);

    let used = antt_facade::check(using, &format!("{cache}.using"), 2);
    let described = describing.describe_axioms(&format!("{cache}.describing"), 2);
    [used, described].map(|it| (!it.is_accepted()).then(|| it.error(0).message().to_string()))
}

#[test]
fn the_consumer_must_approve_its_plugin_profile() {
    let checked = check_whole("profile", &LAYERED, &[LAYER]);
    for pin in [LAYER, USER, LAYER, USER] {
        let [used, described] = errors_with_pin("profile", Some(&checked), pin);
        assert!(described.is_none(), "{described:?}");
        if pin == USER {
            assert!(used.is_none(), "{used:?}");
        } else {
            let message = used.unwrap();
            assert!(message.contains("Added.Above.it"), "{message}");
            let digest = USER.split_once('=').unwrap().1;
            assert!(message.contains(digest), "{message}");
            assert!(message.contains("Plugin roots [\"User\"]"), "{message}");
            assert!(message.contains("Native extensions [\"char\", \"nat\", \"string\"]"), "{message}");
        }
    }
}

#[test]
fn an_axiom_is_taken_only_as_the_whole_check_left_it() {
    let checked = |test| check_whole(test, &LAYERED, &[LAYER]);
    assert_eq!(errors_over("kept", Some(&checked("kept"))), [None, None]);

    let spoiled = |test, file, spoil: fn(String) -> std::io::Result<()>| {
        let folder = checked(test);
        spoil(format!("{folder}/{file}")).unwrap();
        errors_over(test, Some(&folder))
    };
    // Even an identical module in a consumer's own cache can shadow the
    // file we need from the earlier logic step.
    let shadowed = checked("shadowed");
    let (cache, _) = shadowed.rsplit_once('.').unwrap();
    for step in ["using", "describing"] {
        let folder = format!("{cache}.{step}");
        std::fs::create_dir_all(&folder).unwrap();
        let file = "Added.Above.oantt";
        std::fs::copy(format!("{shadowed}/{file}"), format!("{folder}/{file}")).unwrap();
    }
    let empty = std::env::temp_dir().join(format!("antt-axioms-{}-empty", std::process::id()));
    std::fs::create_dir_all(&empty).unwrap();
    for errors in [
        errors_over("bare", None),
        errors_over("unchecked", empty.to_str()),
        spoiled("removed", "Added.Above.oantt", std::fs::remove_file),
        spoiled("cut", "Added.Above.oantt", |it| std::fs::write(it, "cut")),
        spoiled("removed-below", "Added.Below.oantt", std::fs::remove_file),
        spoiled("unlisted", "filed-modules", std::fs::remove_file),
        errors_over("shadowed", Some(&shadowed)),
    ] {
        for error in errors.map(Option::unwrap) {
            assert!(error.contains("as the logic step checked it"), "{error}");
        }
    }
}

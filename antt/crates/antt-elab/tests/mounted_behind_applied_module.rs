// Copyright 2026 Open Rattle contributors
// SPDX-License-Identifier: Apache-2.0

use antt_elab::elab::error::ElabError;
use antt_elab::matter::Matter;
use antt_elab::matter::scope::Finding;
use antt_elab::project::{Library, Mount, Project};
use antt_elab::session::{CheckOptions, check_library};
use antt_terms::with_large_stack;

fn check_errors(name: &str, source: &str) -> Vec<ElabError> {
    let dir = std::env::temp_dir().join(format!("antt-r131-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let write = |file: &str, text: &str| {
        let at = dir.join(file);
        std::fs::create_dir_all(at.parent().expect("a folder")).expect("made");
        std::fs::write(at, text).expect("written");
    };
    write(
        "base/Lib.antt",
        "pub data ℕ : Type 0 where
  zero : ℕ
  suc : ℕ → ℕ

infix 4 ◌≡◌
abbrev pub ◌≡◌ {a} : {A : Type a} → A → A → Type a
◌≡◌ {A = A} x y = Path A x y

abbrev pub refl {a} : {A : Type a} → {x : A} → x ≡ x
refl {x = x} = λ i. x

pub record Some : Type 0 where
  pub n : ℕ
",
    );
    write("lib/Lib.antt", "pub mod P\n");
    write(
        "lib/P.antt",
        "from base use ℕ\nmod P (j : ℕ) where\npub x : ℕ\nx = j\n",
    );
    write(
        "ext/Lib.antt",
        "from base use ℕ, Some\nmod ext ⦃c : Some⦄ where\nunfoldable pub v : ℕ\nv = c.n\n",
    );
    write(
        "plain/Lib.antt",
        "from base use ℕ, zero\npub v : ℕ\nv = zero\n",
    );
    write("r/Lib.antt", source);
    let project = Project {
        file: dir.join("antt-project.json"),
        libraries: vec![
            Library::of_files("r", dir.join("r"), vec![1, 2, 3, 4]),
            Library::of_files("base", dir.join("base"), vec![]),
            Library::of_files("lib", dir.join("lib"), vec![1]),
            Library::of_files("ext", dir.join("ext"), vec![1]),
            Library::of_files("plain", dir.join("plain"), vec![1]),
        ],
        native_extensions: Vec::new(),
        axioms: Vec::new(),
        mounts: vec![
            Mount {
                by: 0,
                library: 3,
                at: "lib.P.seen".to_string(),
            },
            Mount {
                by: 0,
                library: 4,
                at: "lib.P.plain".to_string(),
            },
        ],
        unread: Vec::new(),
    };
    let (unusable, errs) = with_large_stack(move |stack| {
        let checked = check_library(&project, 0, CheckOptions::on(stack)).expect("listed");
        let mut out = Vec::new();
        for module in &checked.modules {
            if let Some(error) = &module.stopped {
                out.push(error.clone());
            }
            for decl in &module.decls {
                out.extend(decl.errors.iter().cloned());
            }
        }
        (checked.unusable, out)
    });
    let _ = std::fs::remove_dir_all(&dir);
    assert!(
        unusable.is_empty(),
        "unexpected unusable files: {unusable:?}"
    );
    errs
}

fn has_not_given(errs: &[ElabError]) -> bool {
    errs.iter().any(|error| {
        matches!(
            error.message.matter(),
            Some(Matter::Scope(f)) if matches!(**f, Finding::PassedOnAtLevelsThatAreNotGiven { .. })
        )
    })
}

fn has_not_given_or_no_module(errs: &[ElabError]) -> bool {
    errs.iter().any(|error| {
        matches!(
            error.message.matter(),
            Some(Matter::Scope(f)) if matches!(
                **f,
                Finding::PassedOnAtLevelsThatAreNotGiven { .. } | Finding::LevelsReachNoModule
            )
        )
    })
}

#[test]
fn mounted_parameterized_library_behind_applied_name_is_refused() {
    let source = "from base use ℕ, suc, zero, Some\nuse lib.P zero as Q\n\ninstance pub local : Some\nlocal = record { n = suc zero }\n\nbad : ℕ\nbad = Q.seen.v\n";
    let errs = check_errors("term", source);
    assert!(has_not_given(&errs), "{errs:#?}");
}

#[test]
fn header_imports_behind_applied_name_are_refused_but_explicit_application_works() {
    for (i, line) in ["from Q.seen use v", "use Q.seen", "use Q.seen.*"]
        .into_iter()
        .enumerate()
    {
        let source = format!(
            "from base use ℕ, suc, zero, Some\nuse lib.P zero as Q\n{line}\n\ninstance pub local : Some\nlocal = record {{ n = suc zero }}\n"
        );
        let errs = check_errors(&format!("header-{i}"), &source);
        let refused = if line == "use Q.seen.*" {
            has_not_given_or_no_module(&errs)
        } else {
            has_not_given(&errs)
        };
        assert!(refused, "{line}: {errs:#?}");
    }

    let explicit = "from base use ℕ, suc, zero, Some, ◌≡◌, refl\nuse lib.P zero as Q\n\ns1 : Some\ns1 = record { n = zero }\n\ninstance pub local : Some\nlocal = record { n = suc zero }\n\nfrom Q.seen ⦃c = s1⦄ use v\n\nproof : v ≡ zero\nunfolding v s1\nproof = refl\n";
    let errs = check_errors("explicit", explicit);
    assert!(errs.is_empty(), "{errs:#?}");
}

#[test]
fn unparameterized_mounted_library_behind_applied_name_remains_accepted() {
    let source = "from base use ℕ, zero\nuse lib.P zero as Q\n\nfrom Q.plain use v\n\na : ℕ\na = v\n\nb : ℕ\nb = Q.plain.v\n";
    let errs = check_errors("plain", source);
    assert!(errs.is_empty(), "{errs:#?}");
}

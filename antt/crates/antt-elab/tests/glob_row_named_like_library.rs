// Copyright 2026 Open Rattle contributors
// SPDX-License-Identifier: Apache-2.0

use antt_elab::elab::error::ElabError;
use antt_elab::hash::Map;
use antt_elab::matter::Matter;
use antt_elab::matter::scope::Finding;
use antt_elab::session::{CheckOptions, MemoryModules, ModuleReport, Status, check_modules};

const TYPES: &str = "pub data T : Type 0 where\n  k1 : T\n  k2 : T\nabbrev pub Eq : {A : Type 0} → A → A → Type 0\nEq {A = A} a b = (i : 𝕀) → A [ i = 0 ↦ a | i = 1 ↦ b ]\nabbrev pub refl : {A : Type 0} → {a : A} → Eq a a\nrefl {a = a} = λ _. a\n";
const L_ROOT: &str = "pub mod A\npub mod Types\npub mod Real\npub mod Evil\npub mod Fake\n";
const L_REAL: &str = "from L.Types use T, k1\nabbrev pub val : T\nval = k1\n";
const L_EVIL: &str = "from L.Types use T, k2\nabbrev pub val : T\nval = k2\n";
const L_FAKE: &str = "pub use L.Evil as Real\n";
const L_SUB: &str = "pub use L.Fake as L\n";

fn check_main(extra: &[(&str, &str)], main_src: &str) -> ModuleReport {
    let mut texts: Map<String, String> = [
        ("L", L_ROOT),
        ("L.Types", TYPES),
        ("L.Real", L_REAL),
        ("L.Evil", L_EVIL),
        ("L.Fake", L_FAKE),
        ("L.A.Sub", L_SUB),
    ]
    .into_iter()
    .map(|(name, src)| (name.to_string(), src.to_string()))
    .collect();
    for (name, src) in extra {
        texts.insert((*name).to_string(), (*src).to_string());
    }
    texts.insert("L.A".to_string(), main_src.to_string());
    antt_terms::with_large_stack(move |stack| {
        let mut modules = MemoryModules(texts);
        let checked = check_modules(&["L.A".into()], &mut modules, CheckOptions::on(stack))
            .expect("session opens");
        checked.module("L.A").expect("main report").clone()
    })
}

fn errors(report: &ModuleReport) -> Vec<&ElabError> {
    let mut out: Vec<&ElabError> = report.stopped.iter().collect();
    for decl in &report.decls {
        out.extend(decl.errors.iter());
    }
    out
}

fn has_glob_refusal(report: &ModuleReport, src: &str, needle: &str) -> bool {
    let at = src.find(needle).expect("test path exists") as u32;
    errors(report).iter().any(|e| {
        e.span.start >= at
            && matches!(
                e.message.matter(),
                Some(Matter::Scope(f)) if matches!(
                    f.as_ref(), Finding::GlobCoversALibrary { name, .. } if name.spelled() == "L"
                )
            )
    })
}

#[test]
fn glob_name_cannot_silently_redirect_a_body_import_from_library() {
    let src = "pub mod Sub\nfrom Sub use *\nmod Q where\n  from L.Real use val\n";
    let report = check_main(&[], src);
    assert!(
        has_glob_refusal(&report, src, "from L.Real"),
        "expected a typed glob/library conflict, got {:?}",
        errors(&report)
    );
}

#[test]
fn rooted_import_and_nearer_explicit_binding_keep_their_meanings() {
    let rooted = "pub mod Sub\nfrom package.L.Types use T, k1, k2, Eq, refl\nfrom Sub use *\nmod Q where\n  from package.L.Real use val\n  ok : Eq val k1\n  ok = refl\n";
    let report = check_main(&[], rooted);
    assert!(report.stopped.is_none(), "{:?}", errors(&report));
    assert!(errors(&report).is_empty(), "{:?}", errors(&report));
    assert!(report.decls.iter().all(|d| d.status == Status::Admitted));

    let nearer = "pub mod Sub\nfrom package.L.Types use T, k1, k2, Eq, refl\nfrom Sub use *\nmod Q where\n  use package.L.Fake as L\n  from L.Real use val\n  ok : Eq val k2\n  ok = refl\n";
    let report = check_main(&[], nearer);
    assert!(report.stopped.is_none(), "{:?}", errors(&report));
    assert!(errors(&report).is_empty(), "{:?}", errors(&report));
}

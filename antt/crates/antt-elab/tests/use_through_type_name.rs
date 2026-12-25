// Copyright 2026 Open Rattle contributors
// SPDX-License-Identifier: Apache-2.0

use antt_elab::elab::error::ElabError;
use antt_elab::hash::Map;
use antt_elab::matter::{
    Matter,
    scope::{Finding, NoItem},
};
use antt_elab::session::{CheckOptions, Checked, MemoryModules, check_with};

const K: &str = "pub data N : Type 0 where\n  a : N\n  b : N\nabbrev pub Eq : {A : Type 0} → A → A → Type 0\nEq {A = A} x y = Path A x y\nabbrev pub refl : {A : Type 0} → {x : A} → Eq x x\nrefl {x = x} = λ i. x\n";
const SWAPPED: &str = "pub from L.K use N, a as b, b as a\n";
const OWN: &str = "pub from L.K use N, a, b, a as x\n";

fn errors(text: &str, modules: &[(&str, &str)]) -> Vec<ElabError> {
    let map: Map<String, String> = modules
        .iter()
        .map(|(name, src)| ((*name).to_string(), (*src).to_string()))
        .collect();
    let text = text.to_string();
    antt_terms::with_large_stack(move |stack| {
        let c: Checked = check_with(
            &text,
            "L.A",
            &mut MemoryModules(map),
            CheckOptions::on(stack),
        );
        let mut errors = Vec::new();
        if let Some(error) = &c.stopped {
            errors.push(error.clone());
        }
        for decl in &c.decls {
            errors.extend(decl.errors.iter().cloned());
        }
        for module in &c.modules {
            if let Some(error) = &module.stopped {
                errors.push(error.clone());
            }
            for decl in &module.decls {
                errors.extend(decl.errors.iter().cloned());
            }
        }
        errors
    })
}

fn refused_constructor_redirect(errors: &[ElabError]) -> bool {
    errors.iter().any(|error| {
        matches!(
            error.message.matter(),
            Some(Matter::Scope(f)) if matches!(
                f.as_ref(),
                Finding::EndsInNoItem { why: NoItem::ConstructorNotPassedOn, .. }
            )
        ) || error
            .message
            .to_string()
            .contains("no line has brought it from a module that shows a member `a`")
    })
}

#[test]
fn swapped_constructor_alias_cannot_redirect_imported_binding() {
    let header = "from L.K use Eq, refl\nfrom L.B use N.a\nproof : Eq a L.K.b\nproof = refl\n";
    let header_two_line =
        "from L.K use Eq, refl\nfrom L.B use N\nfrom N use a\nproof : Eq a L.K.b\nproof = refl\n";
    let body = "from L.K use Eq, refl\nmod Q where\n  from L.B use N.a\n  proof : Eq a L.K.b\n  proof = refl\n";
    let body_two_line = "from L.K use Eq, refl\nmod Q where\n  from L.B use N\n  from N use a\n  proof : Eq a L.K.b\n  proof = refl\n";
    for source in [header, header_two_line, body, body_two_line] {
        assert!(
            refused_constructor_redirect(&errors(source, &[("L.K", K), ("L.B", SWAPPED)])),
            "swapped imported constructor must be refused: {source}"
        );
    }
}

#[test]
fn original_constructor_name_is_accepted() {
    let header = "from L.K use Eq, refl\nfrom L.B use N.a\nproof : Eq a L.K.a\nproof = refl\n";
    let header_two_line =
        "from L.K use Eq, refl\nfrom L.B use N\nfrom N use a\nproof : Eq a L.K.a\nproof = refl\n";
    let body = "from L.K use Eq, refl\nmod Q where\n  from L.B use N.a\n  proof : Eq a L.K.a\n  proof = refl\n";
    let body_two_line = "from L.K use Eq, refl\nmod Q where\n  from L.B use N\n  from N use a\n  proof : Eq a L.K.a\n  proof = refl\n";
    for source in [header, header_two_line, body, body_two_line] {
        assert!(
            errors(source, &[("L.K", K), ("L.B", OWN)]).is_empty(),
            "own constructor import should remain accepted: {source}"
        );
    }
}

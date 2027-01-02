// Copyright 2026 Open Rattle contributors
// SPDX-License-Identifier: Apache-2.0

use antt_elab::elab::error::ElabError;
use antt_elab::hash::Map;
use antt_elab::matter::{Matter, scope::Finding};
use antt_elab::session::{CheckOptions, Checked, MemoryModules, check_with};

const BASE: &str = r#"pub data ℕ : Type 0 where
  zero : ℕ
  suc : ℕ → ℕ
infix 4 ◌≡◌
abbrev pub ◌≡◌ {a} : {A : Type a} → A → A → Type a
◌≡◌ {A = A} x y = Path A x y
abbrev pub refl {a} : {A : Type a} → {x : A} → x ≡ x
refl {x = x} = λ i. x
"#;

fn findings(text: &str, entry: &str, modules: &[(&str, &str)]) -> Vec<ElabError> {
    let map: Map<String, String> = modules
        .iter()
        .map(|(name, src)| ((*name).to_string(), (*src).to_string()))
        .collect();
    let text = text.to_string();
    let entry = entry.to_string();
    antt_terms::with_large_stack(move |stack| {
        let c: Checked = check_with(
            &text,
            &entry,
            &mut MemoryModules(map),
            CheckOptions::on(stack),
        );
        let mut errors = Vec::new();
        if let Some(error) = &c.stopped {
            errors.push(error.clone());
        }
        for decl in &c.decls {
            for error in &decl.errors {
                errors.push(error.clone());
            }
        }
        for module in &c.modules {
            if let Some(error) = &module.stopped {
                errors.push(error.clone());
            }
            for decl in &module.decls {
                for error in &decl.errors {
                    errors.push(error.clone());
                }
            }
        }
        errors
    })
}

fn is_covered_module_operator(err: &ElabError) -> bool {
    matches!(
        err.message.matter(),
        Some(Matter::Scope(f)) if matches!(**f, Finding::CoveredModuleOperator { .. })
    )
}

#[test]
fn record_field_covers_module_operator_in_infix_form() {
    let lib = "pub mod Base\npub mod M\npub mod T\n";
    let m = r#"from lib.Base use ℕ
infixl 6 ◌+◌
abbrev pub ◌+◌ : ℕ → ℕ → ℕ
◌+◌ x y = x
infixl 7 ◌*◌
abbrev pub ◌*◌ : ℕ → ℕ → ℕ
◌*◌ x y = x
"#;
    let t = r#"from lib.Base use ℕ
pub record M : Type 0 where
  pub ◌+◌ : ℕ → ℕ → ℕ
"#;
    let modules = [("lib", lib), ("lib.Base", BASE), ("lib.M", m), ("lib.T", t)];
    let accepted = r#"use lib.M
from lib.T use M
from lib.Base use ℕ, zero

prefix : M → ℕ → ℕ → ℕ
prefix = M.◌+◌

uncovered : ℕ
uncovered = zero M.* zero
"#;
    let errors = findings(accepted, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");

    let refused = r#"use lib.M
from lib.T use M
from lib.Base use ℕ, zero

covered : ℕ
covered = zero M.+ zero
"#;
    let errors = findings(refused, "Test", &modules);
    assert!(errors.iter().any(is_covered_module_operator), "{errors:?}");

    let accepted_reversed = r#"from lib.T use M
use lib.M
from lib.Base use ℕ, zero

prefix : M → ℕ → ℕ → ℕ
prefix = M.◌+◌

uncovered : ℕ
uncovered = zero M.* zero
"#;
    let errors = findings(accepted_reversed, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");

    let refused_reversed = r#"from lib.T use M
use lib.M
from lib.Base use ℕ, zero

covered : ℕ
covered = zero M.+ zero
"#;
    let errors = findings(refused_reversed, "Test", &modules);
    assert!(errors.iter().any(is_covered_module_operator), "{errors:?}");
}

#[test]
fn data_constructor_covers_other_module_operator_in_terms_and_patterns() {
    let lib = "pub mod Base\npub mod M\npub mod T\n";
    let m = r#"from lib.Base use ℕ
pub data Other : Type 0 where
  infixr 5 ◌∷◌
  ◌∷◌ : ℕ → Other → Other
"#;
    let t = r#"from lib.Base use ℕ
pub data M : Type 0 where
  nil : M
  infixr 5 ◌∷◌
  ◌∷◌ : ℕ → M → M
"#;
    let modules = [("lib", lib), ("lib.Base", BASE), ("lib.M", m), ("lib.T", t)];
    let term_entry = r#"use lib.M
from lib.T use M
from lib.Base use ℕ, zero

term : M → M
term m = zero M.∷ m
"#;
    let term_errors = findings(term_entry, "Test", &modules);
    assert!(
        term_errors.iter().any(is_covered_module_operator),
        "expected CoveredModuleOperator for term: {term_errors:?}"
    );

    let pattern_entry = r#"use lib.M
from lib.T use M
from lib.Base use ℕ, zero

pattern : M → M
pattern (x M.∷ xs) = xs
"#;
    let pattern_errors = findings(pattern_entry, "Test", &modules);
    assert!(
        pattern_errors.iter().any(is_covered_module_operator),
        "expected CoveredModuleOperator for pattern: {pattern_errors:?}"
    );
}

#[test]
fn same_constructor_in_module_and_type_remains_accepted() {
    let lib = "pub mod Base\npub mod L\n";
    let l = r#"from lib.Base use ℕ
pub data L : Type 0 where
  nil : L
  infixr 5 ◌∷◌
  ◌∷◌ : ℕ → L → L
"#;
    let modules = [("lib", lib), ("lib.Base", BASE), ("lib.L", l)];
    let entry = r#"use lib.L
from lib.L use L
from lib.Base use ℕ, zero, ◌≡◌, refl

prefix : ℕ → L → L
prefix = L.◌∷◌

term : L
term = zero L.∷ L.nil

pattern : L → L
pattern L.nil = L.nil
pattern (x L.∷ xs) = x L.∷ xs

proof : (zero L.∷ L.nil) ≡ (L.◌∷◌ zero L.nil)
proof = refl
"#;
    let errors = findings(entry, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");
}

#[test]
fn covered_operator_behind_nested_module_row_is_refused() {
    let lib = "pub mod Base\npub mod M\npub mod Q\npub mod T\n";
    let m = r#"from lib.Base use ℕ
infixl 6 ◌+◌
abbrev pub ◌+◌ : ℕ → ℕ → ℕ
◌+◌ x y = x
infixl 7 ◌*◌
abbrev pub ◌*◌ : ℕ → ℕ → ℕ
◌*◌ x y = x
"#;
    let t = r#"from lib.Base use ℕ
pub record M : Type 0 where
  pub ◌+◌ : ℕ → ℕ → ℕ
"#;
    let q = r#"pub use lib.M
pub from lib.T use M
"#;
    let modules = [
        ("lib", lib),
        ("lib.Base", BASE),
        ("lib.M", m),
        ("lib.T", t),
        ("lib.Q", q),
    ];
    let accepted = r#"use lib.Q
from lib.Base use ℕ, zero

uncovered : ℕ
uncovered = zero Q.M.* zero
"#;
    let errors = findings(accepted, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");

    let refused = r#"use lib.Q
from lib.Base use ℕ, zero

covered : ℕ
covered = zero Q.M.+ zero
"#;
    let errors = findings(refused, "Test", &modules);
    assert!(errors.iter().any(is_covered_module_operator), "{errors:?}");
}

#[test]
fn covered_operator_behind_whole_and_rooted_multi_segment_paths() {
    let lib = "pub mod Base\npub mod M\npub mod Q\npub mod T\n";
    let m = r#"from lib.Base use ℕ
infixl 6 ◌+◌
abbrev pub ◌+◌ : ℕ → ℕ → ℕ
◌+◌ x y = x
infixl 7 ◌*◌
abbrev pub ◌*◌ : ℕ → ℕ → ℕ
◌*◌ x y = x
"#;
    let t = r#"from lib.Base use ℕ
pub record M : Type 0 where
  pub ◌+◌ : ℕ → ℕ → ℕ
"#;
    let q = r#"pub use lib.M
pub from lib.T use M
"#;
    let modules = [
        ("lib", lib),
        ("lib.Base", BASE),
        ("lib.M", m),
        ("lib.T", t),
        ("lib.Q", q),
    ];

    let accepted_whole = r#"from lib.Base use ℕ, zero

uncovered_whole : ℕ
uncovered_whole = zero lib.Q.M.* zero

uncovered_rooted : ℕ
uncovered_rooted = zero package.lib.Q.M.* zero
"#;
    let errors = findings(accepted_whole, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");

    let refused_whole = r#"from lib.Base use ℕ, zero

covered : ℕ
covered = zero lib.Q.M.+ zero
"#;
    let errors = findings(refused_whole, "Test", &modules);
    assert!(
        errors.iter().any(is_covered_module_operator),
        "expected CoveredModuleOperator for lib.Q.M.+: {errors:?}"
    );

    let refused_rooted = r#"from lib.Base use ℕ, zero

covered : ℕ
covered = zero package.lib.Q.M.+ zero
"#;
    let errors = findings(refused_rooted, "Test", &modules);
    assert!(
        errors.iter().any(is_covered_module_operator),
        "expected CoveredModuleOperator for package.lib.Q.M.+: {errors:?}"
    );
}

#[test]
fn covered_operator_in_named_block_beside_type_via_own_path() {
    let lib = "pub mod Base\npub mod T\n";
    let t = r#"from lib.Base use ℕ
pub record M : Type 0 where
  pub ◌+◌ : ℕ → ℕ → ℕ
"#;
    let modules = [("lib", lib), ("lib.Base", BASE), ("lib.T", t)];

    let accepted = r#"from lib.Base use ℕ, zero
from lib.T use M

mod M where
  infixl 6 ◌+◌
  abbrev pub ◌+◌ : ℕ → ℕ → ℕ
  ◌+◌ x y = x
  infixl 7 ◌*◌
  abbrev pub ◌*◌ : ℕ → ℕ → ℕ
  ◌*◌ x y = x

uncovered_short : ℕ
uncovered_short = zero M.* zero

uncovered_own : ℕ
uncovered_own = zero Test.M.* zero
"#;
    let errors = findings(accepted, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");

    let refused_short = r#"from lib.Base use ℕ, zero
from lib.T use M

mod M where
  infixl 6 ◌+◌
  abbrev pub ◌+◌ : ℕ → ℕ → ℕ
  ◌+◌ x y = x

covered : ℕ
covered = zero M.+ zero
"#;
    let errors = findings(refused_short, "Test", &modules);
    assert!(
        errors.iter().any(is_covered_module_operator),
        "expected CoveredModuleOperator for M.+: {errors:?}"
    );

    let refused_own = r#"from lib.Base use ℕ, zero
from lib.T use M

mod M where
  infixl 6 ◌+◌
  abbrev pub ◌+◌ : ℕ → ℕ → ℕ
  ◌+◌ x y = x

covered : ℕ
covered = zero Test.M.+ zero
"#;
    let errors = findings(refused_own, "Test", &modules);
    assert!(
        errors.iter().any(is_covered_module_operator),
        "expected CoveredModuleOperator for Test.M.+: {errors:?}"
    );
}

#[test]
fn covered_operator_with_sibling_postfix_does_not_reparse() {
    let lib = "pub mod Base\npub mod M2\npub mod T\n";
    let m2 = r#"from lib.Base use ℕ
infixl 6 ◌+◌
abbrev pub ◌+◌ : ℕ → ℕ → ℕ
◌+◌ x y = x
infixl 9 ◌+
abbrev pub ◌+ : ℕ → ℕ
◌+ x = x
"#;
    let t = r#"from lib.Base use ℕ
pub record M2 : Type 0 where
  pub ◌+◌ : ℕ → ℕ → ℕ
"#;
    let modules = [
        ("lib", lib),
        ("lib.Base", BASE),
        ("lib.M2", m2),
        ("lib.T", t),
    ];
    let entry = r#"use lib.M2
from lib.T use M2
from lib.Base use ℕ, zero

covered : ℕ
covered = zero M2.+ zero
"#;
    let errors = findings(entry, "Test", &modules);
    assert!(!errors.is_empty(), "expected an error");
    assert!(errors.iter().all(is_covered_module_operator), "{errors:?}");
}

fn refused_at(
    text: &str,
    modules: &[(&str, &str)],
    start: usize,
    expected: impl Fn(&antt_elab::matter::scope::Unbound) -> bool,
) {
    let errors = findings(text, "Test", modules);
    assert!(
        errors.iter().any(|e| {
            e.span.start as usize == start
                && matches!(e.message.matter(), Some(Matter::Scope(f))
                    if matches!(&**f, Finding::NotInScope { what } if expected(&what.why)))
        }),
        "expected a scope refusal at byte {start} in {text}: {errors:?}"
    );
}

#[test]
fn the_same_operator_is_covered_above_a_use_line_in_both_spellings() {
    use antt_elab::matter::scope::Unbound;

    let ops = r#"infixl 20 ◌⊗◌!
abbrev pub ◌⊗◌! : Type 0 → Type 0 → Type 0
A ⊗ B ! = Unit {0}
"#;
    let modules = [("p", "pub mod Ops\n"), ("p.Ops", ops)];
    let text = r#"abbrev U : Type 0
U = Unit {0}

infixl 20 ◌⊗◌
abbrev ◌⊗◌ : Type 0 → Type 0 → Type 0
A ⊗ B = ⊥

infixl 30 ◌!
abbrev ◌! : Type 0 → Type 0
A ! = A

mod _ where
  before : U ⊗ U ! → ⊥
  before x = x

  from p.Ops use ◌⊗◌!

  after : U ⊗ U !
  after = tt
"#;
    let after = text.replace("  before : U ⊗ U ! → ⊥\n  before x = x\n\n", "");
    let errors = findings(&after, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");
    for (spelling, offset) in [("◌⊗◌! U U", 0), ("U ⊗ U !", 2)] {
        let before = text.replacen("U ⊗ U !", spelling, 1);
        let start = before.find(spelling).unwrap() + offset;
        refused_at(&before, &modules, start, |why| {
            matches!(why, Unbound::OpenedFurtherDown { .. })
        });
    }
}

#[test]
fn a_bare_word_is_still_part_of_the_hidden_record_name() {
    use antt_elab::matter::scope::Unbound;

    let text = r#"abbrev U : Type 0
U = Unit {0}

abbrev by : Type 0 → Type 0
by X = X

abbrev K : (Type 0 → Type 0) → Type 0 → Type 0
K f A = ⊥

infix 20 ◌by◌
record ◌by◌ (A : (Type 0 → Type 0) → Type 0 → Type 0) (B : Type 0) : Type 1 where
  f : A by B

fromField : ◌by◌ K U → ⊥
fromField ax = ax.f
"#;
    let application = text.replace("A by B", "A (by) B");
    let errors = findings(&application, "Test", &[]);
    assert!(errors.is_empty(), "{errors:?}");
    refused_at(text, &[], text.find("by B").unwrap(), |why| {
        matches!(
            why,
            Unbound::InItsOwnFields { .. } | Unbound::InItsOwn { .. }
        )
    });
}

#[test]
fn a_hidden_prefix_leaves_binary_minus_in_scope() {
    use antt_elab::matter::scope::Unbound;

    let text = r#"data N : Type 0 where
  z : N

infixl 6 ◌-◌
◌-◌ : N → N → N
x - y = x

infix 8 -◌
-◌ : N → N
- x = go x
  where
    go : N → N
    go y = z - y
"#;
    let errors = findings(text, "Test", &[]);
    assert!(errors.is_empty(), "{errors:?}");
    for term in ["- y", "z - - y"] {
        let prefix = text.replace("z - y", term);
        refused_at(&prefix, &[], prefix.rfind("- y").unwrap(), |why| {
            matches!(why, Unbound::InAWhereBlock { .. })
        });
    }
}

// Without the import the axiom gives bottom. Below the import the
// same text admits tt. Check both readings before combining them.
fn check_later_import(header: &str, ops: &str, name: &str, ty: &str, part: &str) {
    use antt_elab::matter::scope::Unbound;
    let modules = [("p", "pub mod Ops\n"), ("p.Ops", ops)];
    let before = format!("{header}  axiom ax : {ty}\n  boom : ⊥\n  boom = ax\n");
    let after = format!("  from p.Ops use {name}\n  ok : {ty}\n  ok = tt\n");
    for text in [&before, &format!("{header}{after}")] {
        let errors = findings(text, "Test", &modules);
        assert!(errors.is_empty(), "{text}: {errors:?}");
    }
    refused_at(
        &format!("{before}{after}"),
        &modules,
        before.rfind(part).unwrap(),
        |why| matches!(why, Unbound::OpenedFurtherDown { .. }),
    );
}

#[test]
fn a_hidden_prefix_can_follow_a_sign_that_also_has_a_postfix_reading() {
    let header = r#"abbrev U : Type 0
U = Unit {0}
infixl 6 ◌-◌
abbrev ◌-◌ : Type 0 → Type 0 → Type 0
A - B = A
infixl 6 ◌-
abbrev ◌- : Type 0 → Type 0
A - = ⊥
mod _ where
  binary : Type 0
  binary = U - U
  explicit : Type 0
  explicit = (U -) - U
"#;
    let ops = r#"infix 12 -◌
abbrev pub -◌ : Type 0 → Type 0
- A = A
"#;
    check_later_import(header, ops, "-◌", "U - - U", "- U");
}

#[test]
fn a_later_prefix_shares_the_level_of_the_next_prefix() {
    let header = r#"abbrev U : Type 0
U = Unit {0}
infixl 6 ◌-◌
abbrev ◌-◌ : Type 0 → Type 0 → Type 0
A - B = A
infixl 6 ◌-
abbrev ◌- : Type 0 → Type 0
A - = ⊥
infix 12 ~◌
abbrev ~◌ : Type 0 → Type 0
~ A = A
mod _ where
"#;
    let ops = r#"infix 12 -◌
abbrev pub -◌ : Type 0 → Type 0
- A = A
"#;
    check_later_import(header, ops, "-◌", "U - - ~ U", "- ~");
}

#[test]
fn a_hidden_infix_can_take_the_outer_operators_middle_word() {
    let header = r#"abbrev U : Type 0
U = Unit {0}
infixl 7 ◌⊗◌
abbrev ◌⊗◌ : Type 0 → Type 0 → Type 0
A ⊗ B = ⊥
infixl 6 ◌⊢◌
abbrev ◌⊢◌ : Type 0 → Type 0 → Type 0
A ⊢ B = B
infixl 6 ◌⊢◌of◌
abbrev ◌⊢◌of◌ : Type 0 → Type 0 → Type 0 → Type 0
A ⊢ B of C = ⊥
mod _ where
"#;
    let ops = r#"infixl 7 ◌⊗◌of◌
abbrev pub ◌⊗◌of◌ : Type 0 → Type 0 → Type 0 → Type 0
A ⊗ B of C = Unit {0}
"#;
    check_later_import(header, ops, "◌⊗◌of◌", "U ⊢ U ⊗ U of U", "⊗");
}

#[test]
fn a_later_prefix_can_supply_the_last_operand_of_a_later_infix() {
    let header = r#"abbrev U : Type 0
U = Unit {0}
infixl 7 ◌⊗◌
abbrev ◌⊗◌ : Type 0 → Type 0 → Type 0
A ⊗ B = A
infixl 7 ◌of
abbrev ◌of : Type 0 → Type 0
A of = A
infixl 7 ◌-◌
abbrev ◌-◌ : Type 0 → Type 0 → Type 0
A - B = ⊥
mod _ where
"#;
    let ops = r#"infixl 7 ◌⊗◌of◌
abbrev pub ◌⊗◌of◌ : Type 0 → Type 0 → Type 0 → Type 0
A ⊗ B of C = Unit {0}
infix 12 -◌
abbrev pub -◌ : Type 0 → Type 0
- A = A
"#;
    check_later_import(header, ops, "◌⊗◌of◌, -◌", "U ⊗ U of - U", "⊗");
}

#[test]
fn a_loose_imported_prefix_leaves_the_postfix_reading_in_scope() {
    let ops = r#"pub data K : Type 0 where
  k : K
infix 4 -◌
pub -◌ : K → K
- x = x
"#;
    let text = r#"data N : Type 0 where
  z : N
infixl 6 ◌-◌
◌-◌ : N → N → N
x - y = x
infixl 6 ◌-
◌- : N → N
x - = x
mod _ where
  go : N
  go = z - - z
  from p.Ops use -◌
  again : N
  again = z - - z
"#;
    let modules = [("p", "pub mod Ops\n"), ("p.Ops", ops)];
    let errors = findings(text, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");
}

#[test]
fn an_invalid_word_chain_cannot_become_a_function_application() {
    use antt_elab::matter::scope::Unbound;
    let text = r#"abbrev by : Type 0
by = Unit {0}
abbrev F : Type 0 → Type 0 → Type 0 → Type 0 → Type 0
F a b c d = ⊥
infix 20 ◌by◌
record ◌by◌ (A B : Type 0) : Type 1 where
  f : F by A by B
axiom ax : ◌by◌ (Unit {0}) (Unit {0})
boom : ⊥
boom = ax.f
"#;
    for call in ["F (by) A (by) B", "F A A B by"] {
        let application = text.replace("F by A by B", call);
        let errors = findings(&application, "Test", &[]);
        assert!(errors.is_empty(), "{call}: {errors:?}");
    }
    refused_at(text, &[], text.find("by A by B").unwrap(), |why| {
        matches!(
            why,
            Unbound::InItsOwnFields { .. } | Unbound::InItsOwn { .. }
        )
    });
}

#[test]
fn a_hidden_pipe_operator_can_take_the_middle_of_a_visible_pair() {
    let header = r#"abbrev U : Type 0
U = Unit {0}
abbrev ∣◌∣ : Type 0 → Type 0
∣ A ∣ = ⊥
abbrev K : Type 0 → Type 0 → Type 0
K A B = A
mod _ where
"#;
    let ops = r#"infixl 6 ◌∣◌
abbrev pub ◌∣◌ {a} : {A : Type a} → A → Type 0 → Type 0
x ∣ B = Unit {0}
"#;
    check_later_import(header, ops, "◌∣◌", "K ∣ U ∣ U", "∣ U ∣");
}

#[test]
fn two_later_operators_can_change_which_one_takes_the_middle_word() {
    let header = r#"abbrev U : Type 0
U = Unit {0}
infixl 7 ◌⊗◌
abbrev ◌⊗◌ : Type 0 → Type 0 → Type 0
A ⊗ B = ⊥
infixl 6 ◌⊢◌of◌
abbrev ◌⊢◌of◌ : Type 0 → Type 0 → Type 0 → Type 0
A ⊢ B of C = ⊥
mod _ where
"#;
    let ops = r#"infixl 7 ◌⊗◌of◌
abbrev pub ◌⊗◌of◌ : Type 0 → Type 0 → Type 0 → Type 0
A ⊗ B of C = Unit {0}
infixl 6 ◌⊢◌
abbrev pub ◌⊢◌ : Type 0 → Type 0 → Type 0
A ⊢ B = B
"#;
    check_later_import(header, ops, "◌⊢◌, ◌⊗◌of◌", "U ⊢ U ⊗ U of U", "⊢");
}

#[test]
fn a_hidden_infix_can_take_the_middle_bar_of_an_enclosing_pair() {
    let header = r#"abbrev U : Type 0
U = Unit {0}
infixl 7 ◌⊗◌
abbrev ◌⊗◌ : Type 0 → Type 0 → Type 0
A ⊗ B = ⊥
abbrev ∣◌∣ : Type 0 → Type 0
∣ A ∣ = A
abbrev ∣◌∣◌∣ : Type 0 → Type 0 → Type 0
∣ A ∣ B ∣ = ⊥
mod _ where
"#;
    let ops = r#"infixl 7 ◌⊗◌∣◌
abbrev pub ◌⊗◌∣◌ : Type 0 → Type 0 → Type 0 → Type 0
A ⊗ B ∣ C = Unit {0}
"#;
    check_later_import(header, ops, "◌⊗◌∣◌", "∣ U ⊗ U ∣ ⊥ ∣", "⊗");
}

#[test]
fn the_longer_visible_operator_keeps_its_middle_word() {
    let source = r#"data N : Type 0 where
  z : N
infixl 5 ◌of◌
◌of◌ : N → N → N
x of y = x
infixl 5 ◌of◌of◌
◌of◌of◌ : N → N → N → N
x of y of w = x
infixl 7 ◌!◌
◌!◌ : N → N → N
x ! y = x
infixl 5 ◌of◌!
◌of◌! : N → N → N
x of y ! = go x
  where
    go : N → N
    go y = y of z of y ! z
"#;
    let errors = findings(source, "Test", &[]);
    assert!(errors.is_empty(), "{errors:?}");
}

#[test]
fn a_hidden_infix_needs_a_prefix_that_binds_in_its_right_operand() {
    use antt_elab::matter::scope::Unbound;
    let loose = r#"data N : Type 0 where
  z : N

infixl 9 ◌!
◌! : N → N
x ! = x

infixl 6 ◌-◌
◌-◌ : N → N → N
x - y = x

infix 4 -◌
-◌ : N → N
- x = x

infixl 9 ◌!◌
◌!◌ : N → N → N
x ! y = go x
  where
    go : N → N
    go y = z ! - y
"#;
    let errors = findings(loose, "Test", &[]);
    assert!(errors.is_empty(), "{errors:?}");
    let tight = loose.replace("infix 4", "infix 12");
    refused_at(&tight, &[], tight.find("! - y").unwrap(), |why| {
        matches!(why, Unbound::InAWhereBlock { .. })
    });
}

#[test]
fn a_hidden_postfix_leaves_infix_uses_in_scope() {
    use antt_elab::matter::scope::Unbound;

    let text = r#"data N : Type 0 where
  z : N

infix 8 -◌
-◌ : N → N
- y = y

infixl 6 ◌!◌
◌!◌ : N → N → N
x ! y = x

infixl 6 ◌!
◌! : N → N
x ! = go x
  where
    go : N → N
    go y = z ! y
"#;
    for term in ["z ! y", "z ! y ! z", "z ! (y ! y)", "z ! - y"] {
        let binary = text.replace("z ! y", term);
        let errors = findings(&binary, "Test", &[]);
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
    for term in ["y !", "z ! y !"] {
        let postfix = text.replace("z ! y", term);
        refused_at(&postfix, &[], postfix.rfind('!').unwrap(), |why| {
            matches!(why, Unbound::InAWhereBlock { .. })
        });
    }
}

#[test]
fn the_complete_qualified_operator_determines_which_field_covers_it() {
    let lib = "pub mod Base\npub mod M\npub mod T\n";
    let m = r#"from lib.Base use ℕ
infixl 6 ◌+◌
abbrev pub ◌+◌ : ℕ → ℕ → ℕ
◌+◌ x y = x
infixl 6 ◌+◌!
abbrev pub ◌+◌! : ℕ → ℕ → ℕ
◌+◌! x y = y
"#;
    let record = r#"from lib.Base use ℕ
pub record M : Type 0 where
  pub ◌+◌! : ℕ → ℕ → ℕ
"#;
    let term = r#"use lib.M
from lib.T use M
from lib.Base use ℕ, zero, suc, ◌≡◌, refl

result : (zero M.+ (suc zero)) ≡ zero
result = refl
"#;
    let short = record.replace("◌+◌!", "◌+◌");
    let long = term.replace("M.+ (suc zero)) ≡ zero", "M.+ (suc zero) !) ≡ suc zero");
    for (fields, yes, no) in [
        (record, term, long.as_str()),
        (short.as_str(), long.as_str(), term),
    ] {
        let modules = [
            ("lib", lib),
            ("lib.Base", BASE),
            ("lib.M", m),
            ("lib.T", fields),
        ];
        let errors = findings(yes, "Test", &modules);
        assert!(errors.is_empty(), "{yes}: {errors:?}");
        let errors = findings(no, "Test", &modules);
        let at = no.find("M.+").unwrap();
        assert!(
            errors
                .iter()
                .any(|e| e.span.start as usize == at && is_covered_module_operator(e)),
            "{no}: {errors:?}"
        );
    }
}

#[test]
fn a_covered_prefix_does_not_hide_a_closed_operator() {
    let lib = "pub mod Base\npub mod M\npub mod T\n";
    let m = r#"from lib.Base use ℕ, suc
infix 8 -◌
abbrev pub -◌ : ℕ → ℕ
- x = x
abbrev pub -◌! : ℕ → ℕ
- x ! = suc x
"#;
    let t = r#"from lib.Base use ℕ
pub record M : Type 0 where
  pub -◌ : ℕ → ℕ
"#;
    let modules = [("lib", lib), ("lib.Base", BASE), ("lib.M", m), ("lib.T", t)];
    let long = r#"use lib.M
from lib.T use M
from lib.Base use ℕ, zero, suc, ◌≡◌, refl

result : (M.- zero !) ≡ suc zero
result = refl
"#;
    let errors = findings(long, "Test", &modules);
    assert!(
        errors.is_empty(),
        "the closed sibling must keep its own reading: {errors:?}"
    );

    let short = r#"use lib.M
from lib.T use M
from lib.Base use ℕ, zero

covered : ℕ
covered = M.- zero
"#;
    let errors = findings(short, "Test", &modules);
    assert!(errors.iter().any(is_covered_module_operator), "{errors:?}");
}

#[test]
fn hiding_an_infix_leaves_its_prefix_and_postfix_siblings_in_scope() {
    use antt_elab::matter::scope::Unbound;

    let text = r#"data N : Type 0 where
  z : N

infixl 5 ◌+◌
◌+◌ : N → N → N
x + y = x

infix 8 -◌
-◌ : N → N
- x = x

infixl 6 ◌-
◌- : N → N
x - = x

infixl 6 ◌-◌
◌-◌ : N → N → N
x - y = go x
  where
    go : N → N
    go y = z + - y
"#;
    for term in ["z + - y", "z - + y", "- y", "z -"] {
        let reading = text.replace("z + - y", term);
        let errors = findings(&reading, "Test", &[]);
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
    for term in ["z - y", "z - - y"] {
        let infix = text.replace("z + - y", term);
        let start = infix.rfind("z -").unwrap() + 2;
        refused_at(&infix, &[], start, |why| {
            matches!(why, Unbound::InAWhereBlock { .. })
        });
    }
}

const BARS: &str = r#"data N : Type 0 where
  z : N

∣◌∣ : N → N
∣ x ∣ = x

⟦◌⟧ : N → N
⟦ x ⟧ = x

infixl 6 ◌-◌
◌-◌ : N → N → N
x - y = x

infixl 9 ◌!
◌! : N → N
x ! = x
"#;

const MINUS: &str = "\ninfix 12 -◌\n-◌ : N → N\n- x = x\n";

#[test]
fn the_closing_bar_finishes_the_left_operand_of_minus() {
    let source = format!(
        "{BARS}
infix 12 -◌
-◌ : N → N
- x = go x
  where
    go : N → N
    go y = ∣ z ∣ - y
"
    );
    for term in ["(∣ z ∣) - y", "∣ ⟦ z ⟧ ∣ - y", "∣ z ∣ - y"] {
        let errors = findings(&source.replace("∣ z ∣ - y", term), "Test", &[]);
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
}

#[test]
fn a_hidden_operator_still_starts_after_a_closing_bar() {
    use antt_elab::matter::scope::Unbound;

    let source = format!(
        "{BARS}{MINUS}
infixl 6 ◌-◌!
◌-◌! : N → N → N
x - y ! = go x
  where
    go : N → N
    go y = ∣ z ∣ - y !
"
    );
    for term in ["(∣ z ∣) - y !", "∣ ⟦ z ⟧ ∣ - y !", "∣ z ∣ - y !"] {
        let text = source.replace("∣ z ∣ - y !", term);
        refused_at(&text, &[], text.rfind("- y !").unwrap(), |why| {
            matches!(why, Unbound::InAWhereBlock { .. })
        });
    }
}

#[test]
fn a_closing_bar_cannot_begin_the_right_operand() {
    use antt_elab::matter::scope::Unbound;

    let source = format!(
        "{BARS}{MINUS}
infixl 9 ◌!◌
◌!◌ : N → N → N
x ! y = go y
  where
    go : N → N
    go y = ∣ z ! ∣
"
    );
    for term in ["∣ (z !) ∣", "∣ z ! ∣", "⟦ ∣ z ! ∣ ! ⟧", "∣ ⟦ z ! ⟧ ! ∣"] {
        let errors = findings(&source.replace("∣ z ! ∣", term), "Test", &[]);
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
    for term in ["z ! - y", "∣ z ! - y ∣", "z ! ∣ y ∣"] {
        let text = source.replace("∣ z ! ∣", term);
        refused_at(&text, &[], text.rfind('!').unwrap(), |why| {
            matches!(why, Unbound::InAWhereBlock { .. })
        });
    }
}

#[test]
fn the_holes_of_a_hidden_record_must_be_expressions() {
    use antt_elab::matter::scope::Unbound;

    let source = r#"abbrev ∣◌∣ : Type 0 → Type 0
∣ X ∣ = X

infixl 6 ◌+◌
abbrev ◌+◌ : Type 0 → Type 0 → Type 0
X + Y = X

record ∣◌∣◌∣ (A B : Type 0) : Type 1 where
  field : ∣ A ∣ + ∣ B ∣
"#;
    for term in [
        "∣ A ∣ + ∣ B ∣",
        "∣ A + B ∣ + ∣ B ∣",
        "∣ A ∣ + ∣ B ∣ + ∣ A ∣",
    ] {
        let text = source.replace("∣ A ∣ + ∣ B ∣", term);
        let errors = findings(&text, "Test", &[]);
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
    for term in ["∣ A ∣ B ∣", "∣ A + B ∣ B ∣"] {
        let text = source.replace("∣ A ∣ + ∣ B ∣", term);
        refused_at(&text, &[], text.find(term).unwrap(), |why| {
            matches!(
                why,
                Unbound::InItsOwnFields { .. } | Unbound::InItsOwn { .. }
            )
        });
    }
}

#[test]
fn a_hidden_operator_needs_an_operand_after_its_last_word() {
    use antt_elab::matter::scope::Unbound;

    let source = format!(
        "{BARS}{MINUS}
infix 12 !◌
!◌ : N → N
! x = x

infixl 9 ◌of
◌of : N → N
x of = x

infix 12 -◌of◌
-◌of◌ : N → N → N
- x of y = go x
  where
    go : N → N
    go y = ∣ - y of ∣
"
    );
    for term in ["∣ - y of ∣", "⟦ - y of ⟧", "- y of !", "∣ - y of ! ∣"] {
        let text = source.replace("∣ - y of ∣", term);
        let errors = findings(&text, "Test", &[]);
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
    let infix = source.replace(
        "infixl 9 ◌of\n◌of : N → N\nx of = x",
        "infixl 9 ◌of◌\n◌of◌ : N → N → N\nx of y = y",
    );
    for term in ["- ⟦ y of z ⟧", "∣ - y ∣ of z", "⟦ - y ⟧ of z"] {
        let errors = findings(&infix.replace("∣ - y of ∣", term), "Test", &[]);
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
    for term in [
        "- y of z",
        "- y of - z",
        "- y of ∣ z ∣",
        "- ⟦ y of z ⟧ of z",
    ] {
        let text = infix.replace("∣ - y of ∣", term);
        refused_at(&text, &[], text.rfind(term).unwrap(), |why| {
            matches!(why, Unbound::InAWhereBlock { .. })
        });
    }
}

#[test]
fn a_hidden_operator_cannot_take_a_part_from_its_enclosing_expression() {
    use antt_elab::matter::scope::Unbound;

    let source = format!(
        "{BARS}{MINUS}
-◌∣ : N → N
- x ∣ = go x
  where
    go : N → N
    go y = ∣ - y ∣
"
    );
    for term in ["∣ - y ∣", "⟦ ∣ - y ∣ ⟧", "∣ - y ! ∣", "∣ - y ∣ - z"] {
        let errors = findings(&source.replace("∣ - y ∣", term), "Test", &[]);
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
    let hidden = source.replace("∣ - y ∣", "- y ∣");
    refused_at(&hidden, &[], hidden.rfind("- y").unwrap(), |why| {
        matches!(why, Unbound::InAWhereBlock { .. })
    });
}

#[test]
fn a_visible_operator_can_fill_a_trailing_hole_that_its_hidden_sibling_lacks() {
    use antt_elab::matter::scope::Unbound;

    let source = format!(
        "{BARS}{MINUS}
infix 12 -◌of◌
-◌of◌ : N → N → N
- x of y = y

-◌of : N → N
- x of = go x
  where
    go : N → N
    go y = ∣ - y of z ∣
"
    );
    let errors = findings(&source, "Test", &[]);
    assert!(errors.is_empty(), "{errors:?}");
    let hidden = source.replace("∣ - y of z ∣", "- y of");
    refused_at(&hidden, &[], hidden.rfind("- y").unwrap(), |why| {
        matches!(why, Unbound::InAWhereBlock { .. })
    });
}

#[test]
fn a_section_can_require_a_prefix_operand() {
    use antt_elab::matter::scope::Unbound;

    let source = format!(
        "{BARS}{MINUS}
infixl 6 ◌+◌
◌+◌ : N → N → N
x + y = x

infixl 7 ◌of◌
◌of◌ : N → N → N
x of y = y

infix 12 -◌of◌
-◌of◌ : N → N → N
- x of y = go x
  where
    go : N → N
    go y = (◌+ - y of z) y
"
    );
    let explicit = source
        .replace("-◌of◌", "other")
        .replace("- x of y =", "other x y =")
        .replace("infix 12 other\n", "");
    let errors = findings(&explicit, "Test", &[]);
    assert!(errors.is_empty(), "{errors:?}");
    refused_at(&source, &[], source.rfind("- y of").unwrap(), |why| {
        matches!(why, Unbound::InAWhereBlock { .. })
    });
}

#[test]
fn a_postfix_before_an_axiom_operator_does_not_make_it_a_prefix() {
    use antt_elab::matter::scope::Unbound;

    let ops = "infixl 20 ◌⊗◌!\nabbrev pub ◌⊗◌! : Type 0 → Type 0 → Type 0\nA ⊗ B ! = Unit {0}\n";
    let modules = [("p", "pub mod Ops\n"), ("p.Ops", ops)];
    let header = r#"abbrev U : Type 0
U = Unit {0}

infixl 20 ◌⊗◌
abbrev ◌⊗◌ : Type 0 → Type 0 → Type 0
A ⊗ B = ⊥

infixl 30 ◌!
abbrev ◌! : Type 0 → Type 0
A ! = A

infix 40 !◌ ⊗◌
abbrev !◌ : Type 0 → Type 0
! A = A

abbrev ⊗◌ : Type 0 → Type 0
⊗ A = A

mod _ where
"#;
    let statement = "  axiom ax : U ! ⊗ U !\n";
    let import = "  from p.Ops use ◌⊗◌!\n";
    let proof = "  boom : ⊥\n  boom = ax\n";
    let before = format!("{header}{statement}{proof}");
    let errors = findings(&before, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");
    let after = format!("{header}{import}{statement}  ok : U ! ⊗ U !\n  ok = tt\n");
    let errors = findings(&after, "Test", &modules);
    assert!(errors.is_empty(), "{errors:?}");
    let hidden = format!("{before}\n{import}");
    refused_at(&hidden, &modules, hidden.rfind("⊗ U").unwrap(), |why| {
        matches!(why, Unbound::OpenedFurtherDown { .. })
    });
}

#[test]
fn a_visible_longer_operator_can_start_like_the_record_being_declared() {
    use antt_elab::matter::scope::Unbound;
    let text = r#"data N : Type 0 where
  z : N

infix 4 ◌≈◌by◌
abbrev ◌≈◌by◌ : N → N → N → Type 0
x ≈ y by n = Unit {0}

infix 4 ◌≈◌
record ◌≈◌ (x y : N) : Type 0 where
  n : N
  same : x ≈ y by n
"#;
    for term in ["◌≈◌by◌ x y n", "x ≈ y by n"] {
        let errors = findings(
            &text.replace("x ≈ y by n\n", &format!("{term}\n")),
            "Test",
            &[],
        );
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
    let short = text.replace("x ≈ y by n\n", "x ≈ y\n");
    refused_at(&short, &[], short.rfind('≈').unwrap(), |why| {
        matches!(
            why,
            Unbound::InItsOwnFields { .. } | Unbound::InItsOwn { .. }
        )
    });
}

#[test]
fn a_hidden_closed_operator_leaves_an_infix_and_a_postfix_in_scope() {
    use antt_elab::matter::scope::Unbound;

    let source = format!(
        "{BARS}
-◌! : N → N
- x ! = go x
  where
    go : N → N
    go y = z - y !
"
    );
    for term in ["z - y !", "∣ z ∣ - y !"] {
        let errors = findings(&source.replace("z - y !", term), "Test", &[]);
        assert!(errors.is_empty(), "{term}: {errors:?}");
    }
    for term in ["- y !", "z - - y !"] {
        let text = source.replace("z - y !", term);
        refused_at(&text, &[], text.rfind("- y !").unwrap(), |why| {
            matches!(why, Unbound::InAWhereBlock { .. })
        });
    }
}

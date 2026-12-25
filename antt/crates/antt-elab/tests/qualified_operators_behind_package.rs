// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! E302: a package keyword and a block named `«package»` stay distinct through resolution and formatting.
//!
//! The mixed-operator cases come from manelsen's openrattleorg/rattle@c357dcf18ccc726ec07a6c9b30ca50d2d86f8eaa.
//! The formatter case comes from raxosiris (Rishi Jindal), rattlelang/rattle@f3b5ff70ad37ca6baffed2e5612e877360602254.

use antt_elab::scope::{FileId, ResKind};
use antt_elab::session::{CheckOptions, Checked, MemoryModules, Status, check_with};
use antt_elab::{fmt, session};

const X: &str = "\
pub data ℕ : Type 0 where
  zero : ℕ
  suc : ℕ → ℕ

infixl 6 ◌+◌
abbrev pub ◌+◌ : ℕ → ℕ → ℕ
zero + m = m
suc n + m = suc (n + m)
";

const FILES: [(&str, &str); 5] = [
    ("lib", "pub mod X\npub mod D\npub mod Use\n"),
    ("lib.X", X),
    ("lib.D", "pub mod «package»\npub mod plain\n"),
    (
        "lib.D.package",
        "from lib.X use ℕ\n\ninfix 5 pick◌also◌\nabbrev pub pick◌also◌ : ℕ → ℕ → ℕ\npick a also b = a\n\ninfixl 4 ◌⊕◌\nabbrev pub ◌⊕◌ : ℕ → ℕ → ℕ\na ⊕ b = a\n",
    ),
    (
        "lib.D.plain",
        "from lib.X use ℕ\n\ninfix 5 pick◌also◌\nabbrev pub pick◌also◌ : ℕ → ℕ → ℕ\npick a also b = a\n\ninfixl 4 ◌⊕◌\nabbrev pub ◌⊕◌ : ℕ → ℕ → ℕ\na ⊕ b = a\n",
    ),
];

const HEADER: &str = "use lib.X\nfrom lib.X use ℕ, zero, suc\n\n";

fn modules(files: &[(&str, &str)]) -> MemoryModules {
    MemoryModules(
        files
            .iter()
            .map(|(name, text)| ((*name).to_string(), (*text).to_string()))
            .collect(),
    )
}

fn check_as(files: &[(&str, &str)], module: &str, text: &str) -> Checked {
    let mut modules = modules(files);
    let (module, text) = (module.to_string(), text.to_string());
    antt_terms::with_large_stack(move |stack| {
        let mut options = CheckOptions::on(stack);
        options.record_info = true;
        check_with(&text, &module, &mut modules, options)
    })
}

fn format_as(files: &[(&str, &str)], module: &str, text: &str) -> String {
    let mut modules = modules(files);
    let (module, text) = (module.to_string(), text.to_string());
    antt_terms::with_large_stack(move |stack| {
        let brought =
            session::operators::brought(&module, &text, &mut modules, Default::default(), stack)
                .expect("the formatter can read the module's operator declarations");
        fmt::format_among(&text, stack, &Default::default(), &brought, 100)
            .expect("the source formats")
    })
}

/// Bindings for operator parts, normalized by declaration text so formatter offset changes do not matter.
fn operator_bindings(checked: &Checked, source: &str) -> Vec<(FileId, String, ResKind)> {
    checked
        .resolutions
        .iter()
        .filter(|resolution| resolution.kind == ResKind::OperatorPart)
        .map(|resolution| {
            let module = if resolution.site.file == FileId(0) {
                source
            } else {
                &checked
                    .modules
                    .iter()
                    .find(|module| module.file == resolution.site.file)
                    .expect("operator declaration module is in the checked session")
                    .src
            };
            let span = resolution.site.span;
            (
                resolution.site.file,
                module[span.start as usize..span.end as usize].to_string(),
                resolution.kind,
            )
        })
        .collect()
}

fn assert_same_operator_bindings(
    before: &Checked,
    before_source: &str,
    after: &Checked,
    after_source: &str,
) {
    assert_eq!(
        operator_bindings(before, before_source),
        operator_bindings(after, after_source),
        "operator declarations resolved differently after formatting\n--- before:\n{before_source}\n--- after:\n{after_source}"
    );
}

/// The `package.` keyword and a named block `«package»` denote distinct operators.
#[test]
fn package_keyword_and_escaped_package_block_do_not_collide() {
    let block = "\
mod «package» where
  pub mod lib where
    pub mod X where
      infixl 6 ◌+◌
      abbrev pub ◌+◌ : ℕ → ℕ → ℕ
      a + b = zero
";
    let text = format!(
        "{HEADER}{block}
first : Path ℕ ((suc zero «package».lib.X.+ suc zero) package.lib.X.+ (suc zero package.lib.X.+ suc zero)) (suc (suc zero))
first = λ i. suc (suc zero)

second : Path ℕ ((suc zero package.lib.X.+ suc zero) package.lib.X.+ (suc zero «package».lib.X.+ suc zero)) (suc (suc zero))
second = λ i. suc (suc zero)

bad : Path ℕ (suc zero «package».lib.X.+ suc zero) (suc zero package.lib.X.+ suc zero)
bad = λ i. zero
"
    );
    let before = check_as(&FILES, "lib.Use", &text);
    assert!(before.stopped.is_none(), "{:?}", before.stopped);
    for name in ["first", "second"] {
        let declaration = before.decls.iter().find(|it| it.name == name).expect(name);
        assert_eq!(
            declaration.status,
            Status::Admitted,
            "{name}: {:?}",
            declaration.errors
        );
    }
    let denied = before
        .decls
        .iter()
        .find(|it| it.name == "bad")
        .expect("bad");
    assert_eq!(denied.status, Status::Rejected, "{:?}", denied.errors);

    let source = text.replace("first : Path", "first   :   Path");
    let formatted = format_as(&FILES, "lib.Use", &source);
    assert_ne!(formatted, source, "the comparison must exercise formatting");
    let after = check_as(&FILES, "lib.Use", &formatted);
    assert!(after.stopped.is_none(), "{:?}", after.stopped);
    for name in ["first", "second"] {
        let old = before.decls.iter().find(|it| it.name == name).expect(name);
        let new = after.decls.iter().find(|it| it.name == name).expect(name);
        assert_eq!(new.status, old.status, "{name}: {:?}", new.errors);
        assert_eq!(new.status, Status::Admitted, "{name}: {:?}", new.errors);
    }
    let old = before
        .decls
        .iter()
        .find(|it| it.name == "bad")
        .expect("bad");
    let new = after.decls.iter().find(|it| it.name == "bad").expect("bad");
    assert_eq!(new.status, old.status, "{:?}", new.errors);
    assert_eq!(new.status, Status::Rejected, "{:?}", new.errors);
    assert_same_operator_bindings(&before, &source, &after, &formatted);
}

/// Parenthesized mixfix operands stay parenthesized when an escaped package path begins their operator.
#[test]
fn formatter_preserves_escaped_package_mixfix_resolution() {
    for path in ["plain", "«package»"] {
        for root in ["", "package.lib.D."] {
            let written = format!("{root}{path}");
            let header = format!("use lib.D.{path}\nfrom lib.X use ℕ\n\n");
            let source =
                format!("{header}f : ℕ → ℕ → ℕ\nf also c = {written}.pick   (also)   also c\n");
            let before = check_as(&FILES, "lib.Use", &source);
            assert!(before.stopped.is_none(), "{written}: {:?}", before.stopped);
            assert_eq!(before.decls[0].status, Status::Admitted, "{written}");
            let formatted = format_as(&FILES, "lib.Use", &source);
            assert_ne!(
                formatted, source,
                "{written}: test must exercise formatter output"
            );
            let after = check_as(&FILES, "lib.Use", &formatted);
            assert!(after.stopped.is_none(), "{written}: {:?}", after.stopped);
            assert_eq!(after.decls[0].status, Status::Admitted, "{written}");
            assert_same_operator_bindings(&before, &source, &after, &formatted);

            let source = format!(
                "{header}data L : Type 0 where\n  infixr 5 ◌∷◌\n  [] : L\n  ◌∷◌ : ℕ → L → L\n\nf : (a b : ℕ) → L\nf a b = a  {written}.⊕   b ∷ []\n"
            );
            let before = check_as(&FILES, "lib.Use", &source);
            assert!(before.stopped.is_none(), "{written}: {:?}", before.stopped);
            let before_f = before.decls.last().expect("f");
            assert_eq!(before_f.status, Status::Rejected, "{written}");
            let before_errors = before_f
                .errors
                .iter()
                .map(|error| error.message.to_string())
                .collect::<Vec<_>>();
            assert!(
                !before_errors.is_empty(),
                "{written}: rejection has no diagnostic"
            );
            let formatted = format_as(&FILES, "lib.Use", &source);
            assert_ne!(
                formatted, source,
                "{written}: test must exercise list formatting"
            );
            let after = check_as(&FILES, "lib.Use", &formatted);
            assert!(after.stopped.is_none(), "{written}: {:?}", after.stopped);
            let after_f = after.decls.last().expect("f");
            assert_eq!(after_f.status, Status::Rejected, "{written}");
            let after_errors = after_f
                .errors
                .iter()
                .map(|error| error.message.to_string())
                .collect::<Vec<_>>();
            assert_eq!(after_errors, before_errors, "{written}");
            assert_same_operator_bindings(&before, &source, &after, &formatted);
        }
    }
}

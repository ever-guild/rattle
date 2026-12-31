// SPDX-License-Identifier: Apache-2.0

const LOW_A: &str = "abbrev pub proposition : Type 1\nproposition = Type 0\n";
const LOW_B: &str = "abbrev pub proposition : Type 1\nproposition = Type 0 → Type 0\n";
const USER: &str = "use Low.Base\nuse Proof.Given\n\npub result : Low.Base.proposition\nresult = Proof.Given.given\n";
const AXIOM: &str = "Proof.Given.given";

#[derive(Debug)]
struct DependencyAxiom;

impl crate::plugin::Plugin for DependencyAxiom {
    fn root(&self) -> &str {
        "Proof"
    }

    fn describe(&self) -> String {
        "the dependency axiom test plug-in".into()
    }

    fn children(&self, name: &str) -> Option<Vec<crate::session::Child>> {
        Some(crate::session::Child::among(["Proof.Given"], name))
    }

    fn module(&self, name: &str) -> Result<crate::plugin::PluginModule, String> {
        if name != "Proof.Given" {
            return Err(format!("no module `{name}`"));
        }
        Ok(crate::plugin::PluginModule::new(
            Some(crate::plugin::BuiltModule {
                stretches: vec![crate::plugin::Stretch::at_the_margin(
                    "given",
                    crate::span::Handle(0),
                )],
                imports: vec![crate::plugin::BuiltImport::new(
                    "Low.Base",
                    crate::span::Handle(1),
                )],
                ..Default::default()
            }),
            Vec::new(),
            "proof-given-v1",
        ))
    }

    fn build<'t>(
        &self,
        _: &crate::plugin::Bracket<'_>,
        _: &mut crate::plugin::Scope<'_, '_, 't>,
    ) -> Result<crate::build::Node, crate::plugin::Refusal> {
        unreachable!("the plug-in exports no syntax")
    }

    fn format(
        &self,
        _: &crate::plugin::Bracket<'_>,
        _: &mut crate::fmt::FmtScope<'_>,
    ) -> Result<String, crate::plugin::Refusal> {
        unreachable!("the plug-in exports no syntax")
    }

    fn fill<'t>(
        &self,
        _: &str,
        mut m: crate::plugin::Filling<'_, 't>,
        mut names: crate::names::NameTable<'_, 't>,
    ) -> Result<(), crate::plugin::Refusal> {
        let at = m.stretch(0);
        let base = m
            .import("Low.Base")
            .expect("the module states Low.Base")
            .as_ref()
            .expect("Low.Base loads");
        let proposition = base.named("proposition")[0].global;
        let mut g = m.builder().group(&[], &[]);
        let ty = g.global(proposition, at);
        let given = names.name(&crate::tests::nm("given"), at)?;
        m.submit(&names, &g.axiom(given, ty).expect("a closed proposition"));
        Ok(())
    }
}

fn proof_plugins() -> crate::plugin::Plugins {
    crate::plugin::Plugins::new(vec![
        std::sync::Arc::new(DependencyAxiom) as std::sync::Arc<dyn crate::plugin::Plugin>
    ])
    .expect("one plug-in root")
}

fn proof_resolver(low: &str) -> crate::plugin::WithPlugins<'static> {
    proof_modules(crate::hash::Map::from_iter([(
        "Low.Base".into(),
        low.to_string(),
    )]))
}

fn proof_modules(modules: crate::hash::Map<String, String>) -> crate::plugin::WithPlugins<'static> {
    crate::plugin::WithPlugins::new(
        Box::new(crate::session::MemoryModules(modules)),
        proof_plugins(),
    )
    .expect("the resolver has no project that could omit the plug-in root")
}

fn proof_options(
    pin: Option<&str>,
    stack: antt_terms::StackBudget,
) -> crate::session::CheckOptions {
    let axioms = pin.map_or_else(Vec::new, |pin| vec![format!("{AXIOM}=sha256:{pin}")]);
    crate::session::CheckOptions {
        axioms: crate::session::AcceptedAxioms::Only(axioms),
        ..crate::session::CheckOptions::on(stack)
    }
}

fn check_user(
    low: &str,
    pin: Option<&str>,
    stack: antt_terms::StackBudget,
) -> crate::session::Checked {
    let mut resolve = proof_resolver(low);
    crate::session::check_with(USER, "User", &mut resolve, proof_options(pin, stack))
}

fn check_user_with_axioms(
    low: &str,
    axioms: crate::session::AcceptedAxioms,
    stack: antt_terms::StackBudget,
) -> crate::session::Checked {
    let mut resolve = proof_resolver(low);
    crate::session::check_with(
        USER,
        "User",
        &mut resolve,
        crate::session::CheckOptions {
            axioms,
            ..crate::session::CheckOptions::on(stack)
        },
    )
}

#[test]
fn a_host_must_opt_into_names_and_a_pin_still_has_to_match() {
    antt_terms::with_large_stack(move |stack| {
        let named = check_user_with_axioms(
            LOW_A,
            crate::session::AcceptedAxioms::Only(vec![AXIOM.to_string()]),
            stack,
        );
        assert_eq!(named.verdict(), crate::session::Verdict::RejectedUser);
        assert_eq!(named.axiom_mode, crate::session::AxiomMode::Strict);
        assert_eq!(
            named
                .not_accepted
                .iter()
                .map(|a| a.whole_name())
                .collect::<Vec<_>>(),
            vec![AXIOM.to_string()],
        );

        let named_development = check_user_with_axioms(
            LOW_A,
            crate::session::AcceptedAxioms::Only(vec![AXIOM.to_string()]).for_development(),
            stack,
        );
        assert_eq!(
            named_development.axiom_mode,
            crate::session::AxiomMode::Development
        );
        assert_eq!(
            named_development.verdict(),
            crate::session::Verdict::AcceptedWithAxioms
        );
        assert!(named_development.not_accepted.is_empty());

        let pin = approval_pin(stack);
        let stale = format!("{AXIOM}=sha256:{}", approval_pin_for(LOW_B, stack));
        for axioms in [
            crate::session::AcceptedAxioms::Only(vec![stale.clone()]),
            crate::session::AcceptedAxioms::Only(vec![stale.clone()]).for_development(),
            crate::session::AcceptedAxioms::Only(vec![AXIOM.to_string(), stale.clone()])
                .for_development(),
        ] {
            let checked = check_user_with_axioms(LOW_A, axioms, stack);
            assert_eq!(checked.verdict(), crate::session::Verdict::RejectedUser);
            assert_eq!(
                checked
                    .not_accepted
                    .iter()
                    .map(|a| a.whole_name())
                    .collect::<Vec<_>>(),
                vec![AXIOM.to_string()],
            );
        }
        let pinned = check_user_with_axioms(
            LOW_A,
            crate::session::AcceptedAxioms::Only(vec![format!("{AXIOM}=sha256:{pin}")]),
            stack,
        );
        assert_eq!(pinned.axiom_mode, crate::session::AxiomMode::Strict);
        assert_eq!(
            pinned.verdict(),
            crate::session::Verdict::AcceptedWithAxioms
        );

        let changed = check_user_with_axioms(
            LOW_B,
            crate::session::AcceptedAxioms::Only(vec![format!("{AXIOM}=sha256:{pin}")])
                .for_development(),
            stack,
        );
        assert_eq!(changed.verdict(), crate::session::Verdict::RejectedUser);
        assert_eq!(
            changed
                .not_accepted
                .iter()
                .map(|a| a.whole_name())
                .collect::<Vec<_>>(),
            vec![AXIOM.to_string()],
        );
    });
}

fn approval_pin(stack: antt_terms::StackBudget) -> String {
    approval_pin_for(LOW_A, stack)
}

fn approval_pin_for(low: &str, stack: antt_terms::StackBudget) -> String {
    // Export the reviewed statement in a separate uncached session.
    let report = check_user(low, None, stack);
    assert!(report.stopped.is_none(), "{:?}", report.stopped);
    assert!(
        report.decls.iter().all(|d| d.errors.is_empty()),
        "{:?}",
        report.decls
    );
    assert!(report.axioms().iter().any(|a| a.whole_name() == AXIOM));
    let (digest, statement) =
        crate::session::axiom_statement(&report.globals, AXIOM, &[], &["Proof"], stack)
            .expect("the checked axiom and its dependency body are printable");
    assert!(!statement.canonical_type.is_empty());
    assert!(
        statement
            .items
            .iter()
            .any(|item| item.name == "Low.Base.proposition" && item.content_hashes.len() == 2)
    );
    digest
}

#[test]
fn a_plugin_filled_axiom_pin_tracks_its_dependency_body() {
    antt_terms::with_large_stack(move |stack| {
        let pin = approval_pin(stack);

        for _ in 0..2 {
            let same = check_user(LOW_A, Some(&pin), stack);
            assert_eq!(same.verdict(), crate::session::Verdict::AcceptedWithAxioms);
            assert!(same.not_accepted.is_empty(), "{:?}", same.not_accepted);
            assert!(same.stopped.is_none(), "{:?}", same.stopped);
            assert!(
                same.decls.iter().all(|d| d.errors.is_empty()),
                "{:?}",
                same.decls
            );
        }

        // Keep the plug-in, imports and axiom type fixed. Change one body.
        let changed = check_user(LOW_B, Some(&pin), stack);
        assert_eq!(changed.verdict(), crate::session::Verdict::RejectedUser);
        assert_eq!(
            changed
                .not_accepted
                .iter()
                .map(|r| r.whole_name())
                .collect::<Vec<_>>(),
            vec![AXIOM.to_string()],
        );
        assert!(changed.stopped.is_none(), "{:?}", changed.stopped);
        assert!(
            changed.decls.iter().all(|d| d.errors.is_empty()),
            "{:?}",
            changed.decls
        );
        assert!(
            changed.modules.iter().all(|m| m.stopped.is_none()),
            "{:?}",
            changed.modules
        );
    });
}

#[test]
fn a_plugin_axiom_pin_is_checked_again_after_a_warm_cache_load() {
    antt_terms::with_large_stack(move |stack| {
        let pin = approval_pin(stack);
        let cache = super::Room::new("plugin-warm-pin");
        let stale = approval_pin_for(LOW_B, stack);
        for (index, approved) in [&pin, &pin, &stale, &pin].into_iter().enumerate() {
            let (progress, heard) = crate::tests::progress::listener();
            let mut resolver = proof_modules(crate::hash::Map::from_iter([
                ("Low.Base".into(), LOW_A.to_string()),
                ("User".into(), USER.to_string()),
            ]));
            let checked = crate::session::check_modules(
                &["User".to_string()],
                &mut resolver,
                crate::session::CheckOptions {
                    progress: Some(progress),
                    cache: Some(crate::session::Cache {
                        dir: cache.0.clone(),
                        threads: 0,
                    }),
                    ..proof_options(Some(approved), stack)
                },
            )
            .expect("the host check opens");
            crate::tests::progress::held_to(
                &heard.lock().unwrap().told,
                [&checked.modules, &checked.opened_for_nothing],
            );
            let user = checked.module("User").expect("the requested module");
            assert!(user.stopped.is_none(), "{:?}", user.stopped);
            assert_eq!(
                matches!(user.origin, crate::session::ModuleOrigin::Artifact { .. }),
                index > 0,
                "pass {index}: {:?}",
                user.origin
            );
            if approved == &stale {
                assert_eq!(user.verdict(), crate::session::Verdict::RejectedUser);
                assert_eq!(
                    user.not_accepted
                        .iter()
                        .map(|r| r.whole_name())
                        .collect::<Vec<_>>(),
                    [AXIOM]
                );
            } else {
                assert_eq!(user.verdict(), crate::session::Verdict::AcceptedWithAxioms);
                assert!(user.not_accepted.is_empty(), "{:?}", user.not_accepted);
            }
        }
    });
}

fn direct_entry(
    low: &str,
    pin: &str,
    stack: antt_terms::StackBudget,
) -> crate::session::entry::Finished {
    direct_entry_with_axioms(
        low,
        crate::session::AcceptedAxioms::Only(vec![format!("{AXIOM}=sha256:{pin}")]),
        stack,
    )
}

fn direct_entry_with_axioms(
    low: &str,
    axioms: crate::session::AcceptedAxioms,
    stack: antt_terms::StackBudget,
) -> crate::session::entry::Finished {
    use crate::session::entry::{Entry, ImportLine};

    const HOST: &str = "proof";
    let mut resolve = proof_resolver(low);
    let opts = crate::session::CheckOptions {
        axioms,
        ..crate::session::CheckOptions::on(stack)
    };
    let imports = [
        ImportLine::new("Low.Base", crate::span::Span::default()),
        ImportLine::new("Proof.Given", crate::span::Span::default()),
    ];
    let mut entry = Entry::open("Host", &imports, &mut resolve, opts).expect("the host opens");
    let base = entry
        .import("Low.Base")
        .expect("stated")
        .as_ref()
        .expect("loaded");
    let proof = entry
        .import("Proof.Given")
        .expect("stated")
        .as_ref()
        .expect("the plugin filled the module");
    let proposition = base.named("proposition")[0].global;
    let given = proof.named("given")[0].global;
    let mut names = crate::names::NameTable::unbranded(HOST);
    let at = crate::span::Span::new(0, HOST.len());
    let built = {
        let mut group = entry.builder().group(&[], &[]);
        let ty = group.global(proposition, at);
        let body = group.global(given, at);
        group.clause(crate::build::Lhs::Alias, body, Vec::new(), at);
        let name = names
            .name(&crate::tests::nm("proof"), at)
            .expect("a host name");
        group
            .function(name, ty)
            .expect("a well-formed host function")
    };
    let submitted = entry.submit(&names, &built);
    assert!(submitted.refused.is_none(), "{:?}", submitted.refused);
    assert_eq!(submitted.reports.len(), 1, "{:?}", submitted.reports);
    assert!(
        submitted.reports[0].errors.is_empty(),
        "{:?}",
        submitted.reports[0].errors
    );
    entry.finish(&names)
}

#[test]
fn direct_entry_uses_the_same_dependency_sensitive_pin() {
    antt_terms::with_large_stack(move |stack| {
        let pin = approval_pin(stack);
        for _ in 0..2 {
            let same = direct_entry(LOW_A, &pin, stack);
            assert_eq!(same.axiom_mode, crate::session::AxiomMode::Strict);
            assert!(
                same.report.not_accepted.is_empty(),
                "{:?}",
                same.report.not_accepted
            );
            assert!(same.report.stopped.is_none(), "{:?}", same.report.stopped);
            assert!(
                same.report.decls.iter().all(|d| d.errors.is_empty()),
                "{:?}",
                same.report.decls
            );
        }

        let changed = direct_entry(LOW_B, &pin, stack);
        assert_eq!(
            changed
                .report
                .not_accepted
                .iter()
                .map(|r| r.whole_name())
                .collect::<Vec<_>>(),
            vec![AXIOM.to_string()],
        );
        assert!(
            changed.report.stopped.is_none(),
            "{:?}",
            changed.report.stopped
        );
        assert!(
            changed.report.decls.iter().all(|d| d.errors.is_empty()),
            "{:?}",
            changed.report.decls
        );
    });
}

#[test]
fn entry_result_reports_development_authorization_for_plugin_axioms() {
    antt_terms::with_large_stack(move |stack| {
        let finished = direct_entry_with_axioms(
            LOW_A,
            crate::session::AcceptedAxioms::Only(vec![AXIOM.to_string()]).for_development(),
            stack,
        );
        assert_eq!(finished.axiom_mode, crate::session::AxiomMode::Development);
        assert!(finished.report.not_accepted.is_empty());
    });
}

#[inline(never)]
fn finish_after_budget_floor<'t>(
    entry: crate::session::entry::Entry<'t>,
    names: &crate::names::NameTable<'_, 't>,
) -> crate::session::entry::Finished {
    // Cross the budget in a single frame and keep the array live through finish.
    const PAD: usize = antt_terms::StackBudget::MARGIN + (128 << 10);
    let pad = [0_u8; PAD];
    std::hint::black_box(&pad);
    let finished = entry.finish(names);
    std::hint::black_box(pad[0]);
    finished
}

#[test]
fn entry_finish_does_not_authorize_a_pin_when_its_finite_stack_cannot_print_it() {
    use crate::session::entry::Entry;
    use crate::session::{
        AcceptedAxioms, CheckOptions, NoModules, Verdict, axiom_digest, check_with,
    };
    use crate::span::Span;

    const STACK: usize = 2 * antt_terms::StackBudget::MARGIN;
    const SRC: &str = "axiom pub given : Type 0\n";

    std::thread::Builder::new()
        .stack_size(8 * STACK)
        .spawn(|| {
            // Set a smaller budget than the reservation so the test can cross the floor safely.
            let stack = antt_terms::StackBudget::at_thread_entry(STACK);
            let baseline = check_with(
                SRC,
                "Host",
                &mut NoModules,
                CheckOptions::on(antt_terms::StackBudget::UNLIMITED),
            );
            assert!(baseline.stopped.is_none(), "{:?}", baseline.stopped);
            let digest = axiom_digest(
                &baseline.globals,
                "Host.given",
                &[],
                &[],
                antt_terms::StackBudget::UNLIMITED,
            )
            .expect("a separate report run can print the reviewed axiom");
            let spec = format!("Host.given=sha256:{digest}");

            let pinned = check_with(
                SRC,
                "Host",
                &mut NoModules,
                CheckOptions {
                    axioms: AcceptedAxioms::Only(vec![spec.clone()]),
                    ..CheckOptions::on(antt_terms::StackBudget::UNLIMITED)
                },
            );
            assert_eq!(pinned.verdict(), Verdict::AcceptedWithAxioms);
            assert!(pinned.not_accepted.is_empty(), "{:?}", pinned.not_accepted);

            let opts = CheckOptions {
                axioms: AcceptedAxioms::Only(vec![spec]),
                ..CheckOptions::on(stack)
            };
            let mut entry = Entry::open("Host", &[], &mut NoModules, opts).expect("opens");
            let mut names = crate::names::NameTable::unbranded("given");
            let at = Span::new(0, 5);
            let built = {
                let mut builder = entry.builder();
                let mut group = builder.group(&[], &[]);
                let ty = group.universe(crate::build::Level::num(0), at);
                let given = names.name(&crate::tests::nm("given"), at).expect("a name");
                group.axiom(given, ty).expect("a well-formed axiom")
            };
            let submitted = entry.submit(&names, &built);
            assert!(submitted.refused.is_none(), "{:?}", submitted.refused);
            assert_eq!(submitted.reports.len(), 1, "{:?}", submitted.reports);
            assert!(
                submitted.reports[0].errors.is_empty(),
                "{:?}",
                submitted.reports[0].errors
            );

            let finished = finish_after_budget_floor(entry, &names);
            assert!(
                finished.report.stopped.is_none(),
                "{:?}",
                finished.report.stopped
            );
            assert!(
                finished.report.decls[0].errors.is_empty(),
                "{:?}",
                finished.report.decls[0].errors
            );
            assert_eq!(
                finished
                    .report
                    .not_accepted
                    .iter()
                    .map(|r| r.whole_name())
                    .collect::<Vec<_>>(),
                vec!["Host.given".to_string()],
                "the pin is the only reason the otherwise checked axiom is not accepted",
            );
        })
        .expect("the small test thread starts")
        .join()
        .expect("the budget refusal is caught by the printer, not a stack overflow");
}

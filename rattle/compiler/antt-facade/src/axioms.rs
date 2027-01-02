// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! The axioms that a check accepts.

use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::PathBuf;

use antt_elab::session::BUILT_IN_AXIOMS;
use antt_elab::session::LibraryChecked;
use antt_elab::session::RestedOn;
use antt_elab::session::axiom_statement;
use antt_elab::session::parse_axiom_spec;
use antt_terms::StackBudget;
use antt_terms::globals::Globals;
use antt_terms::globals::ItemRef;
use antt_text::session::print_items;

use crate::check::NATIVE_EXTENSIONS;
use crate::check::load;
use crate::check::report_of;
use crate::project::Project;
use crate::report::Accepted;
use crate::report::Error;
use crate::report::Report;

/// The one module of antt's own that declares axioms. Every session holds it.
const CLASSICAL: &str = "Prim.Axiom";

#[derive(Clone)]
pub(crate) struct Grant {
    place: String,
    pins: BTreeSet<String>,
}

impl Project {
    /// Pass a reviewed user axiom as `NAME=sha256:HEX`. Repeat it for each
    /// approved plugin profile. A bare name can describe an axiom or accept
    /// one of AnTT's built-in axioms.
    pub fn accept_axiom(&mut self, spec: &str) {
        let (whole_name, pin) = match parse_axiom_spec(spec) {
            Ok(parsed) => parsed,
            Err(message) => {
                self.problems.push(message);
                return;
            }
        };
        if let Some((module, name)) = whole_name.rsplit_once('.')
            && let Some(place) = self.place_of(module)
        {
            let (module, name) = (module.to_string(), name.to_string());
            let axiom = RestedOn { module, name };
            let pin = pin.map(str::to_ascii_lowercase);
            if let Some(grant) = self.axioms.get_mut(&axiom) {
                if pin.is_none() != grant.pins.is_empty() {
                    self.problems.push(format!("mixed name and pin for axiom `{whole_name}`"));
                } else {
                    grant.pins.extend(pin);
                }
            } else {
                self.axioms.insert(axiom, Grant { place, pins: pin.into_iter().collect() });
            }
        } else {
            self.problems.push(undeclared(whole_name));
        }
    }

    pub(crate) fn unpinned_axiom(&self) -> Option<String> {
        self.axioms.iter().find_map(|(axiom, grant)| {
            let name = axiom.whole_name();
            (grant.pins.is_empty() && !BUILT_IN_AXIOMS.contains(&name.as_str())).then_some(name)
        })
    }

    pub(crate) fn axiom_specs(&self) -> Vec<String> {
        let mut specs = Vec::new();
        for (axiom, grant) in &self.axioms {
            let name = axiom.whole_name();
            if grant.pins.is_empty() {
                specs.push(name);
            } else {
                specs.extend(grant.pins.iter().map(|pin| format!("{name}=sha256:{pin}")));
            }
        }
        specs
    }

    /// Show what the rejected check saw. Only the caller can approve a pin.
    pub(crate) fn refused_pins<'a>(
        &self,
        checked: &LibraryChecked,
        plugins: impl Iterator<Item = &'a str>,
        stack: StackBudget,
    ) -> BTreeMap<RestedOn, String> {
        let refused = checked.modules.iter().flat_map(|it| &it.not_accepted);
        let plugins = plugins.collect::<Vec<_>>();
        let mut notes = BTreeMap::new();
        for axiom in refused {
            if !self.axioms.contains_key(axiom) || notes.contains_key(axiom) {
                continue;
            }
            let name = axiom.whole_name();
            let text = match axiom_statement(&checked.globals, &name, &NATIVE_EXTENSIONS, &plugins, stack) {
                Some((hex, statement)) => format!(
                    "\n  No approved pin matches the observed sha256:{hex}\n  Type {}\n  Native extensions {:?}\n  Plugin roots {:?}",
                    statement.canonical_type, statement.native_extensions, statement.plugins
                ),
                None => "\n  Cannot check the pin without the complete statement and its dependencies".to_string(),
            };
            notes.insert(axiom.clone(), text);
        }
        notes
    }

    /// Gives [`Report::axioms`], or fails if an accepted name isn't an axiom's. It checks no proof.
    pub fn describe_axioms(&self, cache: &str, threads: usize) -> Report {
        let (project, cache) = (self.folders_alone(), PathBuf::from(cache));
        report_of(move |stack| {
            let described = describe(project, cache, threads, stack);
            Ok(Accepted {
                axioms: described.map_err(|message| vec![Error::without_location(message)])?,
                ..Accepted::default()
            })
        })
    }

    fn place_of(&self, module: &str) -> Option<String> {
        if module == CLASSICAL {
            return Some("antt itself".to_string());
        }

        let root = module.split('.').next()?;
        let (_, folder) = self.folders.iter().find(|(library, _)| library == root)?;
        Some(folder.display().to_string())
    }
}

fn describe(
    project: Project,
    cache: PathBuf,
    threads: usize,
    stack: StackBudget,
) -> Result<Vec<String>, String> {
    if let Some(problem) = project.problems.first() {
        return Err(problem.clone());
    }
    if project.axioms.is_empty() {
        return Ok(Vec::new());
    }

    let axioms = project.axioms.clone();
    let mut modules = BTreeSet::from_iter(axioms.keys().map(|it| it.module.clone()));
    modules.remove(CLASSICAL);
    let loaded = load(project, &Vec::from_iter(modules), cache, threads, stack)?;

    let mut descriptions = Vec::new();
    for (axiom, Grant { place, .. }) in &axioms {
        let name = axiom.whole_name();
        let statement = statement_of(&loaded.globals, &name, stack)?;
        let lines = statement.trim_end().replace('\n', "\n    ");
        descriptions.push(format!("axiom {name}, in {place}\n    {lines}\n"));
    }
    Ok(descriptions)
}

/// The axiom as antt's kernel holds it: with whole names and its module's parameters, and with no operator
/// or hidden argument. Its source could read as another statement.
fn statement_of(globals: &Globals, name: &str, stack: StackBudget) -> Result<String, String> {
    let is_axiom = |id: &_| globals.def(*id).is_some_and(|it| it.body.is_assumed());
    let Some(axiom) = globals.lookup(name).filter(is_axiom) else {
        return Err(undeclared(name));
    };

    print_items(globals, &[ItemRef::Def(axiom)], stack)
        .map_err(|refusal| format!("can't print the axiom `{name}`: {refusal}"))
}

fn undeclared(name: &str) -> String {
    format!("the logic declares no axiom `{name}`")
}

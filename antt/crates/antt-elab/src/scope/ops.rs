// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! The operators in scope, and the resolution of an application sequence by them (spec §2.4).

use super::means::Dotted;
use super::*;

/// [`OpId`]s from here on index the sequence's [`Qualified`] operators, not the [`OpIndex`].
pub(super) const QUALIFIED: u32 = 1 << 31;

/// An operator whose first part is written behind a module, `a X.* b` (spec §2.4).
pub(super) struct Qualified {
    /// `X.◌*◌`
    pub(super) name: String,
    /// the same as a host may refuse it; none behind `package`
    path: Option<String>,
    /// with the first part as it is written, `X.*`
    pub(super) pattern: Vec<fixity::PatElem>,
    /// A member covers this spelling only if the resolver selects the full operator.
    pub(super) covered: Option<Box<crate::matter::scope::Finding>>,
    pub(super) info: OpInfo,
    pub(super) sites: Vec<LeadsTo>,
}

impl Qualified {
    pub(super) fn has_part(&self, text: &str) -> bool {
        (self.pattern.iter()).any(|it| matches!(it, fixity::PatElem::Part(part) if part == text))
    }

    /// Whether it begins with a hole, and its first part.
    pub(super) fn first(&self) -> (bool, &str) {
        match &self.pattern[..] {
            [fixity::PatElem::Part(part), ..] => (false, part),
            [_, fixity::PatElem::Part(part), ..] => (true, part),
            _ => unreachable!("holes and parts alternate"),
        }
    }
}

/// The use selected by the resolver, indexed by the start of each sign.
struct PartUse {
    op: OpId,
    first: bool,
    last: bool,
}

impl OpsHere<'_, '_> {
    fn starts_operand(
        &self,
        item: Option<&SeqItem>,
        used: &crate::hash::Map<u32, PartUse>,
    ) -> bool {
        use fixity::{Operators, PatElem::Hole};
        match item {
            Some(SeqItem::Operand(_) | SeqItem::SigmaBinder(..)) => true,
            Some(SeqItem::Part { text, span }) => {
                // A closing part ends the enclosing hole even if it can
                // start an operand in another position.
                used.get(&span.start).is_none_or(|next| next.first)
                    && self.starting_with(false, text).next().is_some()
            }
            Some(SeqItem::Section { op, kept, .. }) => {
                !matches!(self.pattern(*op).first(), Some(Hole)) || kept.first() == Some(&true)
            }
            _ => false,
        }
    }

    /// A shared sign can begin an operand or continue the one on its left.
    /// Keep a visible use in that position even if another use is hidden.
    fn fits_here(
        &self,
        items: &[SeqItem],
        at: usize,
        part: &str,
        pattern: &[fixity::PatElem],
        used: &crate::hash::Map<u32, PartUse>,
    ) -> bool {
        use fixity::{
            Operators,
            PatElem::{Hole, Part},
        };

        if let SeqItem::Part { span, .. } = &items[at]
            && let Some(here) = used.get(&span.start)
        {
            // A continuation belongs to its opener. Under R2 a longer
            // name wins only when one operator took the additional parts.
            let chosen = self.pattern(here.op);
            if !here.first
                || chosen
                    .strip_prefix(pattern)
                    .is_some_and(|rest| !rest.is_empty())
            {
                return false;
            }
        }
        let starts = match at.checked_sub(1).map(|i| &items[i]) {
            None | Some(SeqItem::Joins(..) | SeqItem::Times(_) | SeqItem::SigmaBinder(..)) => true,
            Some(SeqItem::Section { op, kept, .. }) => {
                matches!(self.pattern(*op).last(), Some(Hole)) && kept.last() == Some(&false)
            }
            Some(SeqItem::Part { span, .. }) if let Some(previous) = used.get(&span.start) => {
                !previous.last || matches!(self.pattern(previous.op).last(), Some(Hole))
            }
            // On a failed read there is no winner. Keep the scope
            // diagnostic for a missing operand of a hidden operator.
            Some(SeqItem::Part { text, .. }) => self.with_part(text).into_iter().any(|op| {
                self.pattern(op)
                    .windows(2)
                    .any(|p| matches!(p, [Part(word), Hole] if word == text))
            }),
            _ => false,
        };
        if !matches!(pattern.first(), Some(Hole)) {
            return starts || fixity::closed_argument(self, part, Some(pattern));
        }
        if starts && self.starting_with(false, part).next().is_some() {
            return false;
        }
        // Later parts distinguish longer names. For a single sign the
        // next operand distinguishes an infix from a postfix.
        if pattern.len() > 3 {
            return true;
        }
        let right = self.starts_operand(items.get(at + 1), used);
        matches!(pattern.last(), Some(Hole)) == right
            || !self
                .starting_with(true, part)
                .any(|op| matches!(self.pattern(op).get(2), Some(Hole)) == right)
    }
}

impl<'a, 't> Scoper<'a, 't> {
    /// Runs `read` on one sequence. An operator written behind a module counts in that sequence alone.
    pub(super) fn a_sequence<T>(&mut self, read: impl FnOnce(&mut Self) -> T) -> T {
        let from = self.qualified.0.len();
        let around = std::mem::replace(&mut self.qualified.1, from);
        let read = read(self);
        self.qualified.0.truncate(from);
        self.qualified.1 = around;
        read
    }

    /// Whether `name` (written `text`, ending at `first` in `table`) begins an operator: the table has no `first`, but has operators that begin so. If so, records them for the rest of the
    /// sequence.
    #[inline(never)]
    pub(super) fn begins_an_operator(
        &mut self,
        (name, span): (Dotted<'_>, Span),
        (table, first): (&ModuleExports, &str),
        beside: Option<GlobalId>,
    ) -> SResult<bool> {
        if first.contains('.') || self.asked.has_a_row(table, first) {
            return Ok(false);
        }
        // Ported from manelsen, openrattleorg/rattle@c357dcf18ccc726ec07a6c9b30ca50d2d86f8eaa
        // Dotted's display keeps the keyword `package.` distinct from the block `«package»`.
        let text = name.to_string();
        if (self.qualified.0[self.qualified.1..].iter()).any(|it| it.first().1 == text) {
            return Ok(true);
        }
        let all = self.asked.all_of(table).some_names().not_on_a_shelf();
        let from = |begin: String| {
            let from = all.partition_point(|row| row.spelling < begin);
            (all[from..].iter()).take_while(move |row| row.spelling.starts_with(&begin))
        };
        let begins_so = |row: &&Import| {
            atoms::atoms(&row.spelling).next() == Some(first)
                && fixity::is_operator_name(&row.spelling)
                && !row.spelling.contains('.')
        };
        let near = from(first.to_string()).chain(from(format!("{}{first}", atoms::HOLE)));
        let mut rows = Vec::from_iter(near.filter(begins_so));
        rows.dedup_by_key(|row| &row.spelling);
        let dot = text.rfind('.').expect("a qualified operator has a dot");
        let module = &text[..=dot];
        let before = &name.names[..name.names.len() - first.len()];
        for row in &rows {
            let covered = beside.filter(|&item| self.covers(item, row)).map(|item| {
                let owner_names = before.trim_end_matches('.');
                Box::new(crate::matter::scope::Finding::CoveredModuleOperator {
                    written: Self::dotted_name(name),
                    owner: Box::new(Self::dotted_name(Dotted {
                        names: owner_names,
                        ..name
                    })),
                    operator: Box::new(Self::name_spelling(&row.spelling)),
                    of_type: Box::new(self.item_by_its_own_name(item)),
                })
            });
            let recorded = self.resolutions.len();
            let Named::Term(head) = self.module_member(table, &row.spelling, span, name)? else {
                return Ok(false);
            };
            let head = grp!(self).raw_ref(&head);
            let Tm::Head(head) = ast!(self).get(head).clone() else {
                unreachable!("a row is a head");
            };
            let leads_to = |it: Resolution| LeadsTo {
                site: it.site,
                item: it.item,
            };
            let mut pattern = fixity::pattern(&row.spelling);
            let at = usize::from(pattern[0] == fixity::PatElem::Hole);
            pattern[at] = fixity::PatElem::Part(text.clone());
            self.qualified.0.push(Qualified {
                name: format!("{module}{}", row.spelling),
                path: (!name.rooted).then(|| format!("{before}{}", row.spelling)),
                pattern,
                covered,
                info: OpInfo {
                    head,
                    fixity: row.fixity,
                    declarable: fixity::Declarable::Import,
                },
                sites: self.resolutions.drain(recorded..).map(leads_to).collect(),
            });
        }
        Ok(!rows.is_empty())
    }

    /// The operators usable here, for a sequence that began when `watermark` locals were in
    /// scope (see [`OpsHere`]); `self.locals.len()` for right here.
    pub(super) fn ops_at(&self, watermark: usize) -> OpsHere<'_, 't> {
        OpsHere {
            index: &self.ops,
            watermark: (watermark as u32).into(),
            locals: &self.locals,
            pending: &self.pending,
            frames: &self.frames,
            opened: &self.opened,
            qualified: &self.qualified.0[self.qualified.1..],
            globals: self.globals.looks().for_words_and_the_editor(),
            toks: self.toks,
            file: self.file,
            last: Default::default(),
        }
    }

    /// The value an `open` projects from, built afresh in the group's arena: its head as a variable
    /// (by its binder's id) or a global, then its projections.
    pub(super) fn openee_term(&mut self, k: u32, span: Span) -> crate::build::Node {
        let o = self.opened[k as usize].clone();
        let from = self.group_mut().nodes();
        let mut t = match o.head {
            OpenedHead::Local(level) => {
                let var = self.locals[level].var;
                self.group_mut().local(var, span)
            }
            OpenedHead::Global(g) => self.group_mut().global(g, span),
            OpenedHead::Where(f) => {
                (self.group_mut()).where_ref(crate::names::NameRef::of_name_tok(f), span)
            }
        };
        for p in o.projs {
            // (a `.f` token is not a name token; only its token number is kept)
            t = self
                .group_mut()
                .proj(t, crate::names::NameRef::of_name_tok(p), span);
        }
        self.group_mut().made_for_no_text(from);
        t
    }

    /// Rewrite the opened operators among the arena's nodes from `first` on into projections
    /// from their opened values (see [`Head::Opened`], [`Head::ProjOf`]).
    fn rewrite_opened(&mut self, first: usize) {
        for i in first..ast!(self).len() {
            let r = TmRef(i as u32);
            let Tm::OpApp {
                op: Head::Opened { k },
                parts,
                args,
            } = ast!(self).get(r).clone()
            else {
                continue;
            };
            let name = self.opened[k as usize].name;
            let at = ast!(self).span(r);
            let v = self.openee_term(k, at);
            // (the node it replaces was placed by the operator resolver, which still writes the
            // arena directly: the opened value goes in as a raw reference)
            let v = self.group_mut().raw_take(v, at);
            let op = Head::ProjOf { of: v, field: name };
            self.group_mut()
                .raw_ast()
                .replace(r, Tm::OpApp { op, parts, args });
        }
    }

    /// Resolve a classified sequence that began at `watermark` (spec §2.4), recording each
    /// applied operator's name parts against its declaration site(s).
    pub(super) fn resolve_seq(
        &mut self,
        watermark: usize,
        read: ReadSoFar,
        span: Span,
    ) -> SResult<TmRef> {
        let items = &read.items;
        if items.iter().any(|it| matches!(it, SeqItem::Joins(..))) {
            self.refuse_hidden_operator_parts(watermark, &read, &[])?;
            return self.joined_in_a_term(items, span);
        }
        // (where each Σ binder stands, and the depth beneath it)
        let binders: Vec<(u32, u32)> = (items.iter())
            .filter_map(|item| match item {
                SeqItem::SigmaBinder(_, depth, _, at) => Some((at.start, *depth)),
                _ => None,
            })
            .collect();
        let names_too = self.parts_that_are_names_too(items);
        let behind = std::mem::take(&mut self.behind_a_block);
        // the resolver writes the group's arena while it reads the scope: the view of the scope is
        // written out here field by field ([`Self::ops_at`] would borrow all of `self`), so that the
        // arena can be lent beside it
        let ops = OpsHere {
            index: &self.ops,
            watermark: (watermark as u32).into(),
            locals: &self.locals,
            pending: &self.pending,
            frames: &self.frames,
            opened: &self.opened,
            qualified: &self.qualified.0[self.qualified.1..],
            globals: self.globals.looks().for_words_and_the_editor(),
            toks: self.toks,
            file: self.file,
            last: Default::default(),
        };
        let group = self
            .group
            .as_mut()
            .expect("a sequence is resolved inside a group");
        let first_new = group.raw_ast_ref().len();
        let r = fixity::resolve_in(group.raw_ast(), &ops, items, span, self.stack);
        group.raw_synced();
        // an opened name applied as an operator: the field projected from the opened value
        // (docs/surface-syntax.md §2.2 "record", open). Also after a refusal: a probe leaves its nodes in the arena
        self.rewrite_opened(first_new);
        self.refuse_hidden_operator_parts(
            watermark,
            &read,
            r.as_ref().map_or(&[], |r| r.uses.as_slice()),
        )?;
        let r = r.map_err(|e| self.with_the_name_that_the_part_hides(e))?;
        if !behind.is_empty() {
            let later = r.uses.iter().flat_map(|(_, parts)| parts.iter().skip(1));
            let later: crate::hash::Set<&Span> = later.collect();
            if let Some(at) = behind.iter().find(|at| !later.contains(at)) {
                return self.err(*at, Plain::GoesOnBehindADoBlock);
            }
        }
        let ops = self.ops_at(watermark);
        let taken = read.taken.into_inner();
        if !taken.is_empty() {
            let closing = fixity::closing_among(&ops, &r.uses);
            let misread =
                |(part, closes, _): &&_| Some(closing.binary_search(part).is_ok()) != *closes;
            if let Some((.., name)) = taken.iter().find(misread) {
                return self.argument_or_call(*name);
            }
        }
        let mut rows = Vec::new();
        for (op, parts) in &r.uses {
            if let (false, Some(part)) = (binders.is_empty(), parts.first()) {
                let before = binders.partition_point(|(at, _)| *at < part.start);
                let depth = binders[..before].last().map(|(_, depth)| *depth);
                fixity::Operators::answer_beneath(&ops, depth.unwrap_or(watermark as u32));
            }
            let in_scope = op.0 < QUALIFIED;
            if let Some((at, (part, usable))) = parts
                .iter()
                .find_map(|at| Some((at, names_too.get(&at.start)?)))
                && in_scope
                && ops.reads_without(*op, &|k| {
                    (parts.get(k)).is_some_and(|at| names_too.contains_key(&at.start))
                })
            {
                return self.finds_cold(*at, |_| {
                    crate::matter::scope::Finding::NamePartIsANameToo {
                        name: Self::name_spelling(part),
                        operator: Self::name_spelling(ops.index.name(*op)),
                        the_name_is_refused_here: !usable,
                    }
                });
            }
            if in_scope && !matches!(ops.winner(*op), Winner::Local(..)) {
                let (name, at) = (ops.index.name(*op), parts.first().copied().unwrap_or(span));
                self.refuse_hidden(name, name, at)?;
                // (a nearer module has the name)
                if self.frames.means(name).is_none() && self.lookup_pending(name).is_none() {
                    return self.err(at, self.is_not_in_scope(name));
                }
            }
            if let Some(it) = ops.qualified(*op) {
                let at = parts.first().copied().unwrap_or(span);
                if let Some(covered) = it.covered.as_deref() {
                    return self.finds_cold(at, |_| covered.clone());
                }
                if let Some(path) = it.path.as_deref() {
                    self.refuse_for_the_host(Dotted::plain(path), at)?;
                }
            }
            if let Head::Global(g, _) = fixity::Operators::info(&ops, *op).head {
                self.refuse_a_bundle(g, parts.first().copied().unwrap_or(span))?;
            }
            for site in ops.sites(*op) {
                for &p in parts {
                    rows.push((p, site));
                }
            }
        }
        for (p, site) in rows {
            self.record(p, site, ResKind::OperatorPart);
        }
        Ok(r.tm)
    }

    /// A hidden mixfix name still claims its written parts, including parts the built-in
    /// connectives consume before the operator resolver sees a sequence.
    fn refuse_hidden_operator_parts(
        &self,
        watermark: usize,
        read: &ReadSoFar,
        uses: &[(OpId, Vec<Span>)],
    ) -> SResult<()> {
        let items = &read.items;
        if items.len() < 2 {
            return Ok(());
        }
        let part_at = |at: usize| -> Option<(&str, Span)> {
            match &items[at] {
                SeqItem::Part { text, span } => Some((text, *span)),
                SeqItem::Joins(and, span) => Some((if *and { "∧" } else { "∨" }, *span)),
                SeqItem::Operand(_) => {
                    let i = read.words.binary_search_by_key(&at, |&(pos, _)| pos).ok()?;
                    let token = read.words[i].1;
                    Some((self.text(token), self.span(token)))
                }
                _ => None,
            }
        };
        // Use the same coverage rule as a reference to the full name.
        // Look up only the operators that could start in this sequence.
        let mut later = std::collections::BTreeSet::new();
        for (_, frame) in self.frames.outward() {
            if frame.operators_below.is_empty() {
                continue;
            }
            for at in 0..items.len() {
                if let Some((part, _)) = part_at(at)
                    && let Some(names) = frame.operators_below.get(part)
                {
                    later.extend(names.iter().copied());
                }
            }
        }
        let own = self
            .hidden
            .iter()
            .map(|(name, _)| name.as_str())
            .filter(|name| fixity::is_operator_name(name));
        let covered = later
            .into_iter()
            .filter(|name| self.covered_below(name).is_some());
        let mut hidden_names = own.chain(covered).peekable();
        if hidden_names.peek().is_none() {
            return Ok(());
        }
        let used: crate::hash::Map<_, _> = uses
            .iter()
            .flat_map(|&(op, ref parts)| {
                parts.iter().enumerate().map(move |(i, part)| {
                    (
                        part.start,
                        PartUse {
                            op,
                            first: i == 0,
                            last: i + 1 == parts.len(),
                        },
                    )
                })
            })
            .collect();
        let ops = self.ops_at(watermark);
        for hidden in hidden_names {
            // A record field can bind the spelling of the record being declared.
            // Match the winner at this depth before looking at any shared parts.
            if self
                .locals
                .lookup_among(hidden, watermark)
                .is_some_and(|(_, local)| local.op_fixity)
            {
                continue;
            }
            let pattern = fixity::pattern(hidden);
            use fixity::PatElem::{Hole, Part};
            let leading = usize::from(matches!(pattern.first(), Some(Hole)));
            let [Part(first), rest @ ..] = &pattern[leading..] else {
                continue;
            };
            // A continuation closes an interval opened by an earlier
            // sign. A name inside that interval cannot take its closing sign.
            let mut stops = Vec::new();
            let mut starts = Vec::new();
            for at in (leading..items.len()).rev() {
                let Some((text, span)) = part_at(at) else {
                    continue;
                };
                let here = used.get(&span.start);
                if here.is_some_and(|p| !p.last) {
                    stops.pop();
                }
                if text == first && ops.fits_here(items, at, text, &pattern, &used) {
                    let end = stops.last().copied().unwrap_or(items.len());
                    starts.push((at, span, end));
                }
                if here.is_some_and(|p| !p.first) {
                    stops.push(at);
                }
            }
            let Some(&(at, span, end)) = starts.last() else {
                continue;
            };
            let found = if rest.is_empty()
                || rest.len() == 1 && at + 1 < end && matches!(items[at + 1], SeqItem::Operand(_))
            {
                Some(span)
            } else {
                let mut probe = items.clone();
                for (i, item) in probe.iter_mut().enumerate() {
                    if let Some((text, span)) = part_at(i)
                        && (matches!(item, SeqItem::Joins(..))
                            || matches!(item, SeqItem::Operand(_))
                                && rest.iter().any(|e| matches!(e, Part(p) if p == text)))
                    {
                        *item = SeqItem::Part {
                            text: text.to_owned(),
                            span,
                        };
                    }
                }
                fixity::hidden_parts(&ops, probe, &starts, rest, self.stack)?
            };
            if let Some(at) = found {
                self.refuse_hidden(hidden, hidden, at)?;
            }
        }
        Ok(())
    }

    /// The name parts among `items` that could also be read as names (spec §2.4, R1), by where each begins, each with whether the name can be used here. A name that
    /// [`Self::refuse_hidden`] refuses counts; else what the prelude brings unasked does not. In a pattern only a member of the group, a constructor or a `pattern abbrev`
    /// counts, and a word right after a leading variable is a part, since a variable takes no arguments.
    fn parts_that_are_names_too(&self, items: &[SeqItem]) -> crate::hash::Map<u32, (String, bool)> {
        let begins_with_a_variable = matches!(
            items.first(),
            Some(SeqItem::Operand(t)) if matches!(ast!(self).get(*t), Tm::PatVar(_) | Tm::PatAnon(_))
        );
        let a_name_too = |part: &str| {
            let (local, refused) = (
                self.lookup_local(part).is_some(),
                self.is_refused_beside_an_operator(part),
            );
            let asked = |at| (self.header().imports).is_asked_for(part, refused || at > HEADER);
            let declared = self.frames.means(part).filter(|it| asked(it.at));
            let counts = self.lookup_pending(part).is_some()
                || match self.pattern_mode {
                    true => declared.is_some_and(|it| self.may_head_a_pattern(&it.it)),
                    false => declared.is_some() || local || refused,
                };
            counts.then_some(local || !refused)
        };
        (items.iter().skip(2 * usize::from(begins_with_a_variable)))
            .filter_map(|item| match item {
                SeqItem::Part { text, span } => {
                    a_name_too(text).map(|usable| (span.start, (text.clone(), usable)))
                }
                _ => None,
            })
            .collect()
    }

    /// Converts the operator parser's error into a scope error. When a name part stands where an operand was expected and a name of that
    /// spelling is in scope, adds how to write the name (`(part)`; spec §2.4, R1). Such a name can be in scope: a binder of that
    /// spelling is refused where it stands ([`Self::check_bindable`]), but a definition's, a constructor's or an `open` line's name is not.
    /// Otherwise, where the text may have been meant as a section, adds how one is written ([`crate::habits::Slip::Section`]). And where an operator that
    /// was begun ran out of text at an arrow, `⌜ a ≡ b → c ≡ d ⌝`, says that the arrow ends it, and what to write. (Out of line: its caller recurses as deep as the text nests.)
    #[cold]
    #[inline(never)]
    fn with_the_name_that_the_part_hides(&self, e: fixity::FixityError) -> ScopeError {
        use crate::matter::scope::{Finding, Note};
        let found = match e.message.matter() {
            Some(crate::matter::Matter::Scope(found)) => Some(&**found),
            _ => None,
        };
        let for_an_operand = match found {
            Some(Finding::OperandMissingBeforeAPart { part, .. }) => Some(part.text()),
            _ => None,
        };
        let at_the_end = matches!(found, Some(Finding::OperandMissingAtTheEnd));
        // (`while {n = 0}`, and `f y` beside `◌y◌`: the word before the error's place is a part)
        let before_it = (at_the_end || matches!(found, Some(Finding::BracesBeginAnOperand)))
            .then(|| {
                self.src
                    .get(..e.span.start as usize)?
                    .split_whitespace()
                    .last()
            })
            .flatten()
            .map(|word| word.trim_start_matches('('))
            .filter(|word| self.ops_at(self.locals.len()).is_part(word));
        let ended_within = match found {
            Some(Finding::PartExpectedToContinue {
                begun,
                at_the_end: true,
                ..
            }) => Some(begun),
            _ => None,
        };
        // (not where two modules bring the spelling: the escaped name would be refused as ambiguous)
        let named = for_an_operand.or(before_it).and_then(|part| {
            (self.lookup_frames(part))
                .filter(|v| !matches!(v, Visible::Ambiguous(_)))
                .filter(|v| !self.pattern_mode || self.may_head_a_pattern(v))
                .map(|v| self.name_that_a_part_hides(part, &v))
        });
        // (an operator with an operand left out that fills a parenthesis, outside a pattern, may have been meant as a section; `×` has none)
        let at = e.span.start as usize;
        let (left, right) = (
            self.src.get(..at).unwrap_or(""),
            self.src.get(at..).unwrap_or(""),
        );
        let section = !self.pattern_mode
            && match for_an_operand {
                Some(_) => left.trim_end().ends_with('('),
                None => {
                    at_the_end
                        && right.trim_start().starts_with(')')
                        && !left.trim_end().ends_with('×')
                }
            };
        // (The parser cuts a text at an arrow before the operators are resolved, so an operator that is begun left of one never meets its closing part.)
        let cut_by_an_arrow =
            (ended_within.cloned()).filter(|_| right.trim_start().starts_with('→'));
        let mut e = ScopeError::from(e);
        if let Some(operators) = cut_by_an_arrow {
            found::noting(&mut e.message, Note::CutByAnArrow { operators });
        } else if let Some(name) = named {
            found::noting(&mut e.message, Note::ThePartHidesAName { name });
        } else if section {
            let slip = crate::habits::Slip::Section;
            crate::parse::noting(
                &mut e.message,
                crate::matter::parse::Note::SlipOfForm { slip },
            );
        }
        e
    }

    /// Is `name`, an operator-shaped spelling, bound right here as an operator, by the layers alone: a
    /// local, a pending member of the group, a block, or imports that denote one global or constructors
    /// (not an ambiguous set)? [`Scoper::check_all_ops`] works out the same for every spelling at once;
    /// change the two, and [`OpIndex`], together.
    pub(super) fn binds_operator(&self, name: &str) -> bool {
        let binds = |(_, f): (_, &Frame<'_>)| {
            let brought = f.lines.imports.denotes(name);
            f.names.contains_key(name)
                || brought.is_some_and(|v| !matches!(v, Visible::Ambiguous(_)))
        };
        self.lookup_local(name).is_some()
            || self.lookup_pending(name).is_some()
            || self.frames.outward().any(binds)
    }

    /// Check the operator index against the scope where a sequence of `items` items begins: each
    /// spelling bound or unbound since the last call must agree with [`Scoper::binds_operator`], with
    /// the innermost local, and, if the part maps changed for it, with them. When [`OPS_CHECK_SHARE`]
    /// times the items counted since the previous walk reaches both what that walk was charged and a
    /// count of what this walk visits (imported spellings, the names of the text's own block, locals,
    /// pending members, index entries), [`Scoper::check_all_ops`] runs too. Not listed here is what
    /// each check can miss.
    pub(super) fn check_ops(&mut self, items: usize) {
        for (id, relisted) in self.ops.take_changed() {
            let name = self.ops.name(id);
            assert!(
                self.ops.is_bound_at(id, self.locals.len() as u32) == self.binds_operator(name)
                    && self.ops.innermost_local(id)
                        == self.lookup_local(name).map(|(k, _)| k as u32)
                    && (!relisted || self.ops.is_listed_as_bound(id)),
                "antt's list of operators in scope disagrees with the names in scope about `{name}`{}, after `{name}` was bound or went out of scope",
                self.in_module()
            );
        }
        self.ops_read += items as u64;
        // (a walk visits at least these, whatever the previous one was charged: so the first walk of a
        // scope checker, and the first after a big import, waits until what is read covers a step for each)
        let at_least = self.header().imports.len()
            + self.frames[FILE].names.len()
            + self.locals.len()
            + self.pending.len()
            + self.ops.len();
        if self.ops_read.saturating_mul(OPS_CHECK_SHARE) >= self.ops_walked.max(at_least as u64) {
            self.check_all_ops("before an expression");
        }
    }

    /// `" in module M"`, for a panic's message.
    fn in_module(&self) -> String {
        (self.module_name.as_ref()).map_or(String::new(), |m| format!(" in module {m}"))
    }

    /// Check, in one pass over the layers of the scope and one over the index, that the spellings
    /// which the index has bound right here are the operator-shaped names that a layer binds, and
    /// that the part maps hold just those that are bound; `found` says where, for the message.
    ///
    /// Each local, block, name and index entry visited costs a step, plus a step per eight bytes of a
    /// name read, plus, for an entry, [`OpIndex::listing_steps`]. The logarithmic cost of sorting and
    /// binary search is not charged.
    pub(super) fn check_all_ops(&mut self, found: &str) {
        self.ops_read = 0;
        let cost = |n: &str| 1 + n.len() / 8;
        let is_op = fixity::is_operator_name;
        let mut steps = 0;
        let mut bound: TextSet<&str> = TextSet::default();
        for l in self.locals.iter() {
            steps += 1 + l.name.as_deref().map_or(0, cost);
            bound.extend(l.name.as_deref().filter(|n| is_op(n)));
        }
        for p in self.pending.iter() {
            steps += cost(&p.name);
            bound.extend(Some(p.name.as_str()).filter(|n| is_op(n)));
        }
        for f in self.frames.iter() {
            steps += 1 + f.names.sum(|n, _| cost(n)) + f.lines.imports.sum(cost);
            bound.extend(f.operators());
        }
        let mut met = 0;
        for id in (0..self.ops.len() as u32).map(OpId) {
            let name = self.ops.name(id);
            steps += cost(name) + self.ops.listing_steps(id);
            let here = bound.contains(name);
            met += usize::from(here);
            assert!(
                self.ops.is_bound_at(id, self.locals.len() as u32) == here
                    && self.ops.is_listed_as_bound(id),
                "antt's list of operators in scope disagrees with the names in scope about `{name}`{}; found by the full check {found}",
                self.in_module()
            );
        }
        if met != bound.len() {
            let name = bound.sorted().find(|n| !self.ops.has_met(n));
            panic!(
                "antt's list of operators in scope is missing `{}`, which is in scope{}; found by the full check {found}",
                name.expect("one more is bound than was met"),
                self.in_module()
            );
        }
        self.ops_walked = steps as u64;
        #[cfg(test)]
        {
            self.ops_walked_in_all += self.ops_walked;
            self.ops_walks += 1;
        }
    }

    /// Plant one event or fault for the tests of [`Scoper::check_ops`]. A fault leaves a layer or the
    /// index as a bug in it might. The text must have a token: bindings are placed at its first.
    #[cfg(test)]
    pub(crate) fn plant(&mut self, what: OpsFault) {
        use optable::Layer::Frame;
        let (op, at) = (OpsFault::OPERATOR, TokIx(0));
        match what {
            OpsFault::BlockBinds => {
                let bound = self
                    .frames
                    .bind_top(op.into(), Visible::Where(at), &mut self.ops);
                bound.expect("the innermost block already binds the planted operator");
            }
            OpsFault::LocalBinds => {
                self.push_local(Some(op), at, self.span(at), LocalKind::Term, false);
            }
            OpsFault::LocalLeaves => self.truncate_locals(self.locals.len() - 1),
            OpsFault::IndexForgets => self.ops.unbind(op, Frame),
            OpsFault::IndexInvents => self.ops.bind(op, Frame),
            OpsFault::IndexForgetsUntold => self.ops.forget_untold(op),
            OpsFault::AnotherSlot => self.ops.move_innermost_local(op),
            OpsFault::Unlisted(key) => self.ops.relist(op, key, false),
            OpsFault::Listed(key) => self.ops.relist(op, key, true),
            OpsFault::LayerDoesNotReport => self
                .frames
                .bind_top_untold("◌⊗◌".into(), Visible::Where(at)),
        }
    }

    /// [`Scoper::check_ops`], run as at the start of a sequence of `items` items.
    #[cfg(test)]
    pub(crate) fn check_ops_as_at_a_sequence(&mut self, items: usize) {
        self.check_ops(items);
    }
}

// SPDX-License-Identifier: Apache-2.0

//! A link reads the same inputs as the step it reuses. The inventory includes
//! both source spellings, mounted manifests and the targets of symbolic links.

use crate::project::Project;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

type Files = BTreeMap<PathBuf, (PathBuf, String)>;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Inputs {
    project: Option<PathBuf>,
    source: Option<PathBuf>,
    files: Files,
    output: Option<PathBuf>,
    supplied: BTreeSet<PathBuf>,
    mounted: Option<PathBuf>,
}

fn path_error(at: &Path) -> impl Fn(std::io::Error) -> String + '_ {
    move |e| format!("{}: {e}", at.display())
}

fn key(at: &Path) -> Result<PathBuf, String> {
    let path = std::path::absolute(at).map_err(path_error(at))?;
    path.to_str()
        .ok_or_else(|| format!("{} has no UTF-8 spelling", path.display()))?;
    Ok(path)
}

// A file at the destination is replaced, even if it is a link.
fn destination(at: &Path) -> Result<PathBuf, String> {
    let path = key(at)?;
    let name = path
        .file_name()
        .ok_or_else(|| format!("{} is no file", at.display()))?;
    let dir = path.parent().expect("an absolute file path has a parent");
    key(&dir.canonicalize().map_err(path_error(dir))?.join(name))
}

fn absent(at: &Path) -> Result<bool, String> {
    match at.symlink_metadata() {
        Ok(_) => Ok(false),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(path_error(at)(e)),
    }
}

fn remember(files: &mut Files, at: &Path) -> Result<(), String> {
    let why = path_error(at);
    let real = at.canonicalize().map_err(&why)?;
    if !real.metadata().map_err(&why)?.is_file() {
        return Err(format!("{} is no regular file", at.display()));
    }
    let bytes = std::fs::read(at).map_err(&why)?;
    let hash = if at.extension().is_some_and(|ext| ext == "iantt")
        && let Some(sum) = super::archive_id(&bytes)
    {
        format!("archive:{sum}")
    } else {
        crate::artifact::sha256(&bytes)
    };
    files.insert(key(at)?, (key(&real)?, hash));
    Ok(())
}

fn inventory(files: &mut Files, root: &Path) -> Result<(), String> {
    if absent(root)? {
        return Ok(());
    }
    let mut pending = vec![root.to_path_buf()];
    let mut visited = BTreeSet::new();
    while let Some(dir) = pending.pop() {
        let why = path_error(&dir);
        let real = dir.canonicalize().map_err(&why)?;
        if !visited.insert(real) {
            return Err(format!(
                "{} leads back to another source directory",
                dir.display()
            ));
        }
        let entries = std::fs::read_dir(&dir).map_err(&why)?;
        for entry in entries {
            let entry = entry.map_err(&why)?;
            let at = entry.path();
            let kind = entry.file_type().map_err(path_error(&at))?;
            if kind.is_dir() {
                pending.push(at);
            } else if crate::project::input_file(&at) {
                remember(files, &at)?;
            } else if kind.is_symlink()
                && crate::project::module_folder(&at)
                && at.metadata().map_err(path_error(&at))?.is_dir()
            {
                pending.push(at);
            }
        }
    }
    Ok(())
}

impl Inputs {
    pub(crate) fn read(project: &Project) -> Result<Self, String> {
        let mut files = Files::new();
        for path in project.input_paths()? {
            remember(&mut files, &path)?;
        }
        for root in project.libraries.iter().filter_map(|it| it.src()) {
            inventory(&mut files, root)?;
        }
        let source = project
            .libraries
            .first()
            .and_then(|it| it.src())
            .map(key)
            .transpose()?;
        Ok(Self {
            project: Some(key(&project.file)?),
            source,
            files,
            ..Default::default()
        })
    }

    pub(super) fn saved(&self, to: Option<&Path>) -> Result<serde_json::Value, String> {
        let output = to.map(destination).transpose()?;
        Ok(serde_json::json!([
            self.project,
            self.source,
            self.files,
            output
        ]))
    }

    pub(super) fn from_record(value: serde_json::Value) -> Result<Self, String> {
        type Record = (Option<PathBuf>, Option<PathBuf>, Files, Option<PathBuf>);
        let (project, source, files, output): Record =
            serde_json::from_value(value).map_err(|_| "missing build inputs")?;
        if let Some(at) = &project {
            if !at.is_absolute()
                || !files.contains_key(at)
                || source.as_ref().is_none_or(|path| !path.is_absolute())
                || output.as_ref().is_some_and(|path| !path.is_absolute())
            {
                return Err("incomplete project inputs".into());
            }
        } else if source.is_some() || !files.is_empty() || output.is_some() {
            return Err("a source inventory has no project".into());
        }
        Ok(Self {
            project,
            source,
            files,
            output,
            supplied: BTreeSet::new(),
            mounted: None,
        })
    }

    /// The CLI writes the archive beside its record. Reusing the pair at a
    /// different location would check the files in the original working tree.
    pub(super) fn check_place(&self, path: &Path) -> Result<(), String> {
        if let Some(output) = &self.output
            && path.canonicalize().map_err(path_error(path))? != *output
        {
            return Err(format!(
                "{} was written at another location. Run that step again",
                path.display()
            ));
        }
        Ok(())
    }

    /// A host can supply a sum without an archive path. When the reader
    /// mounts a source tree for this library, bind the record to that tree.
    /// Keep the spelling so a retargeted mount is checked again on exit.
    pub(super) fn bind_mount(&mut self, root: &str, project: &Project) -> Result<(), String> {
        if self.output.is_some() || self.source.is_none() {
            return Ok(());
        }
        let name = antt_text::show::first_name(root);
        self.mounted = project
            .library(name)
            .and_then(|index| project.libraries[index].src())
            .map(key)
            .transpose()?;
        self.check_mount()
    }

    fn check_mount(&self) -> Result<(), String> {
        if let (Some(mount), Some(source)) = (&self.mounted, &self.source)
            && source != mount
            && source.canonicalize().map_err(path_error(source))?
                != mount.canonicalize().map_err(path_error(mount))?
        {
            return Err(format!(
                "{} was built from another source directory {}. Run that step again",
                mount.display(),
                source.display()
            ));
        }
        Ok(())
    }

    /// A step that checked a sibling can supply a missing text. This applies
    /// only after the link has matched that text to its owner's record.
    pub(super) fn supplied_by_owner(&mut self, root: &str, module: &str) {
        let Some(src) = &self.source else { return };
        let (library, _) = root.split_once('.').unwrap_or((root, ""));
        let Some(suffix) = module
            .strip_prefix(library)
            .and_then(|it| it.strip_prefix('.'))
        else {
            return;
        };
        if crate::project::check_module_name(suffix).is_err() {
            return;
        }
        let path = suffix
            .split('.')
            .fold(src.clone(), |at, part| at.join(part));
        self.supplied.insert(path.with_extension("antt"));
        self.supplied.insert(path.join("Lib.antt"));
    }

    // The digest recorded for an archive includes the check of its trailer.
    // The location also matters when two worktrees build the same bytes.
    fn matches_output(&self, files: &Files, path: &Path, sum: &str) -> bool {
        files.get(path).is_some_and(|(real, hash)| {
            self.output.as_ref().is_none_or(|output| output == real)
                && hash.strip_prefix("archive:") == Some(sum)
        })
    }

    // The inventory keeps the spelling under the source root. The publisher
    // resolves links in the parent directory and replaces the final name.
    fn published_path(&self, files: &Files, sum: &str) -> Result<Option<PathBuf>, String> {
        let Some(output) = &self.output else {
            return Ok(None);
        };
        for (path, (real, hash)) in files {
            if real == output
                && hash.strip_prefix("archive:") == Some(sum)
                && destination(path)? == *output
            {
                return Ok(Some(path.clone()));
            }
        }
        Ok(None)
    }

    /// Compare a step with the sources it saw. A parent can contain a child
    /// archive, so expand the parent first. A step that already read the
    /// archive must still see that exact file, including its original path.
    fn restore_children(
        &self,
        root: &str,
        linked: &Steps,
        files: &mut Files,
    ) -> Result<bool, String> {
        let Some(src) = &self.source else {
            return Ok(false);
        };
        let mut sealed = false;
        // A module name precedes its descendants in the ordered map.
        for (name, (sum, owner)) in linked {
            if owner.source != self.source || owner.project != self.project {
                continue;
            }
            let Some((_, child)) = name.split_once('.') else {
                // A library may publish inside its source tree after its
                // children. An earlier input at that path still counts.
                if name != root
                    && let Some(path) = owner.published_path(files, sum)?
                    && path.starts_with(src)
                    && !self.files.contains_key(&path)
                {
                    files.remove(&path);
                }
                continue;
            };
            crate::project::check_module_name(child)?;
            let folder = child.split('.').fold(src.clone(), |at, part| at.join(part));
            let archive = folder.with_extension("iantt");
            if (name != root && self.files.contains_key(&archive))
                || !owner.matches_output(files, &archive, sum)
                || !absent(&folder)?
                || !absent(&folder.with_extension("antt"))?
            {
                continue;
            }
            sealed |= name == root;
            files.remove(&archive);
            if let Some(old) = self.files.get(&archive) {
                files.insert(archive, old.clone());
            }
            for (file, entry) in owner.files.range(folder.clone()..) {
                if !file.starts_with(&folder) {
                    break;
                }
                files.insert(file.clone(), entry.clone());
            }
        }
        Ok(sealed)
    }

    pub(super) fn check(&self, step: Option<(&str, &str, &Steps)>) -> Result<(), String> {
        let Some(at) = &self.project else {
            return Ok(());
        };
        self.check_mount()?;
        if step.is_some()
            && self.output.is_some()
            && let Some(home) = at.parent()
            && absent(home)?
        {
            // The link matched the whole project or an enclosing archive.
            return Ok(());
        }
        let mut now = Self::read(&Project::read(at)?)?;
        let mut sealed = false;
        let mut output = None;
        if let Some((root, sum, linked)) = step {
            output = self.published_path(&now.files, sum)?;
            sealed = self.restore_children(root, linked, &mut now.files)?;
        }
        let same = |path: &&PathBuf| {
            self.files.get(*path) == now.files.get(*path)
                || Some(*path) == output.as_ref()
                || (sealed && self.supplied.contains(*path) && !now.files.contains_key(*path))
        };
        let paths = self.files.keys().chain(now.files.keys());
        if let Some(path) = paths.into_iter().find(|it| !same(it)) {
            return Err(format!(
                "input that changed at {}. Run that step again",
                path.display()
            ));
        }
        Ok(())
    }
}

pub(super) type Steps = BTreeMap<String, (String, Inputs)>;

pub(super) fn check_steps(steps: &Steps) -> Result<(), String> {
    for (root, (sum, inputs)) in steps {
        inputs
            .check(Some((root, sum, steps)))
            .map_err(|why| format!("{root} read an {why}"))?;
    }
    Ok(())
}

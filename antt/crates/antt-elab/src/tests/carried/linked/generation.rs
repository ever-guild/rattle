// SPDX-License-Identifier: Apache-2.0

//! Two barriers place a publication between the sum and the first read of a part.

use super::*;

#[derive(Debug)]
struct SwappingArchive {
    current: std::sync::RwLock<(Arc<dyn crate::session::Archive>, bool)>,
    read_old_sum: Arc<std::sync::Barrier>,
    published: Arc<std::sync::Barrier>,
    first_sum: std::sync::atomic::AtomicBool,
}

impl SwappingArchive {
    fn new(old: Arc<dyn crate::session::Archive>) -> Arc<Self> {
        Arc::new(Self {
            current: std::sync::RwLock::new((old, false)),
            read_old_sum: Arc::new(std::sync::Barrier::new(2)),
            published: Arc::new(std::sync::Barrier::new(2)),
            first_sum: std::sync::atomic::AtomicBool::new(true),
        })
    }

    fn publish(&self, next: Arc<dyn crate::session::Archive>, incomplete: bool) {
        *self.current.write().expect("archive lock") = (next, incomplete);
    }

    fn enter_sum_gate(&self) {
        self.read_old_sum.wait();
        self.published.wait();
    }
}

impl crate::session::Archive for SwappingArchive {
    fn open(
        &self,
        file: crate::session::FileBelow<'_>,
    ) -> std::io::Result<(u64, Box<dyn std::io::Read + '_>)> {
        use std::io::Read as _;
        let (current, incomplete) = self.current.read().expect("archive lock").clone();
        if incomplete && file != crate::session::FileBelow::Sum {
            return Err(std::io::ErrorKind::NotFound.into());
        }
        let (length, mut reader) = current.open(file)?;
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes)?;
        if file == crate::session::FileBelow::Sum
            && self
                .first_sum
                .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            self.enter_sum_gate();
        }
        Ok((length, Box::new(std::io::Cursor::new(bytes))))
    }

    fn parts(&self) -> Vec<String> {
        self.current.read().expect("archive lock").0.parts()
    }

    fn has_rests(&self) -> bool {
        self.current.read().expect("archive lock").0.has_rests()
    }
}

fn public_host_generation(
    tag: &'static str,
    body: &str,
) -> (Arc<dyn crate::session::Archive>, Vec<u8>) {
    let room = Room::new(tag);
    let text = format!("{HEAD}pub k : N\nk = {body}\n");
    let handed = vec![("Aa", vec![("Aa.Top", text)])];
    STATEMENTS_ALONE.set(true);
    HANDS_BACK.set(true);
    let made = showing(Some("Aa"), || step(&room, "Aa", &["Aa.Top"], handed, &[]));
    HANDS_BACK.set(false);
    STATEMENTS_ALONE.set(false);
    assert!(made.accepted(), "{}", brief(&made));

    let bytes = crate::interface::written("Aa", &made.handed_back.parts);
    let record = crate::interface::record(
        "Aa",
        &bytes,
        made.table.interfaces().expect("interface record"),
    );
    let all: Arc<dyn AsRef<[u8]> + Send + Sync> = Arc::new(bytes);
    let archive = crate::interface::Interface::lent(all).expect("archive parses");
    (Arc::new(archive), record)
}

fn public_host_options(
    room: &Path,
    cache_name: &str,
    archive: Arc<dyn crate::session::Archive>,
    record: Vec<u8>,
    stack: antt_terms::StackBudget,
) -> CheckOptions {
    CheckOptions {
        cache: Some(Cache {
            dir: room.join(cache_name),
            threads: 0,
        }),
        cache_below: vec![Below {
            dir: room.join("Aa"),
            modules: Default::default(),
            under: vec!["Aa.".into()],
            archive: Some(archive),
        }],
        interfaces: Taken::LinkedBy(vec![record]),
        ..CheckOptions::on(stack)
    }
}

// An absent plug-in asks the host for the part saved by the lower step.
fn over_parts() -> WithPlugins<'static> {
    let absent = Texts {
        root: "Aa",
        modules: Vec::new(),
        secret_stated: true,
        stands_below: false,
        turns: false,
        keeps: false,
        meanwhile: Default::default(),
    };
    let plugins = Plugins::new(vec![Arc::new(absent)]).expect("one library");
    WithPlugins::new(Box::new(MemoryModules(Map::default())), plugins).expect("a library")
}

fn host_check_with(
    room: &Room,
    cache_name: &str,
    archive: Arc<dyn crate::session::Archive>,
    record: Vec<u8>,
) -> crate::session::Checked {
    let (room, cache_name) = (room.0.clone(), cache_name.to_string());
    antt_terms::with_large_stack(move |stack| {
        let mut resolve = over_parts();
        crate::session::check_with(
            "from Aa.Top use N, k\n\npub c : N\nc = k\n",
            "Cc.Top",
            &mut resolve,
            public_host_options(&room, &cache_name, archive, record, stack),
        )
    })
}

fn host_entry_open(
    room: &Room,
    cache_name: &str,
    archive: Arc<dyn crate::session::Archive>,
    record: Vec<u8>,
) -> Result<(), String> {
    let (room, cache_name) = (room.0.clone(), cache_name.to_string());
    antt_terms::with_large_stack(move |stack| {
        let imports = [crate::session::entry::ImportLine::new(
            "Aa.Top",
            Span::default(),
        )];
        let mut resolve = over_parts();
        crate::session::entry::Entry::open(
            "Cc.Top",
            &imports,
            &mut resolve,
            public_host_options(&room, &cache_name, archive, record, stack),
        )
        .map(drop)
        .map_err(|why| format!("{why:?}"))
    })
}

fn publish_while_sum_is_held(
    gate: Arc<SwappingArchive>,
    next: Arc<dyn crate::session::Archive>,
    incomplete: bool,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        gate.read_old_sum.wait();
        gate.publish(next, incomplete);
        gate.published.wait();
    })
}

#[test]
fn the_first_plain_step_holds_the_cache_until_it_has_written_its_parts() {
    let room = Room::new("first-plain-step");
    let dir = room.0.join("Cc");
    std::fs::create_dir(&dir).expect("empty cache");
    let run = |carries| {
        let cc = vec![("Cc.Top", HEAD.to_string())];
        step_if_it_opens(&room, ("Cc", &["Cc.Top"]), vec![("Cc", cc)], &[], carries)
    };
    let reader = crate::session::lock_step_for_read(&dir).expect("lower cache");
    let refused = run(true).err().expect("a reader still holds the cache");
    assert!(
        refused.contains("already being written or read"),
        "{refused}"
    );
    assert!(std::fs::read_dir(&dir).expect("cache").next().is_none());

    let plain = run(false).expect("no parts to remove or write");
    assert!(plain.accepted(), "{}", brief(&plain));
    assert!(!dir.join("carried").exists());
    drop(reader);

    // Check the lock while the module is read, after the prelude has returned.
    let during = |room: &Room| {
        let why = crate::session::lock_step_for_read(&room.0.join("Cc")).unwrap_err();
        assert!(why.contains("still running"), "{why}");
        std::fs::write(room.0.join("observed"), []).expect("record the check");
    };
    MEANWHILE.set(Some([during, |_| {}]));
    let retry = run(true).expect("the reader is gone");
    assert!(retry.accepted(), "{}", brief(&retry));
    assert!(room.0.join("observed").is_file());
    assert!(dir.join("carried/sum").is_file());
    assert!(crate::session::lock_step_for_read(&dir).is_ok());
}

#[cfg(target_os = "linux")]
#[test]
fn a_writer_follows_the_locked_directory_while_its_name_moves() {
    use std::os::unix::fs::symlink;

    let room = Room::new("linked-output-alias");
    let (a, b, link) = (room.0.join("A"), room.0.join("B"), room.0.join("Cc"));
    std::fs::create_dir(&a).expect("output");
    std::fs::create_dir(&b).expect("other output");
    symlink(&a, &link).expect("output alias");
    fn point(room: &Room, folder: &str) {
        let temp = room.0.join("next");
        symlink(room.0.join(folder), &temp).expect("new alias");
        std::fs::rename(temp, room.0.join("Cc")).expect("replace alias");
        std::fs::write(room.0.join(format!("visited-{folder}")), []).expect("record the move");
    }
    let publish = || {
        let cc = vec![("Cc.Top", HEAD.to_string())];
        step_if_it_opens(&room, ("Cc", &["Cc.Top"]), vec![("Cc", cc)], &[], true)
            .expect("one output generation")
    };
    MEANWHILE.set(Some([|r| point(r, "B"), |r| point(r, "A")]));
    let built = publish();
    assert!(room.0.join("visited-B").is_file() && room.0.join("visited-A").is_file());
    assert!(
        std::fs::read_dir(&b)
            .expect("other output")
            .next()
            .is_none()
    );
    assert!(built.accepted(), "{}", brief(&built));
    assert!(a.join("carried/sum").is_file());
    let again = publish();
    let top = again.module("Cc.Top").expect("module report");
    let file = top.checked_file_at.as_ref().expect("checked file");
    assert!(file.starts_with(&link), "{}", file.display());
    assert!(file.is_file());
}

#[test]
fn an_absent_lower_cache_cannot_turn_into_a_step_during_a_check() {
    let room = Room::new("linked-empty");
    let dir = room.0.join("empty");
    let reader = crate::session::lock_step_for_read(&dir).expect("initially absent");
    assert!(reader.unchanged() && !dir.exists());
    let writer = crate::session::lock_step_for_write(&dir).expect("first publication");
    assert!(!reader.unchanged());
    assert!(writer.unchanged());
}

#[test]
#[cfg(target_os = "linux")]
fn a_retained_lock_reads_one_generation_through_a_moving_alias() {
    use crate::session::{FileBelow, StepReaders};
    use std::os::unix::fs::symlink;

    let room = Room::new("linked-step-alias");
    let (a, b, link) = (room.0.join("A"), room.0.join("B"), room.0.join("lower"));
    let files = [
        FileBelow::Sum,
        FileBelow::Part("Lib"),
        FileBelow::Checked("Lib"),
        FileBelow::Records("Lib"),
        FileBelow::Rests("Lib"),
    ];
    for (root, bytes) in [(&a, b"old"), (&b, b"new")] {
        for file in files {
            let at = file.place_in(root);
            std::fs::create_dir_all(at.parent().expect("cache folder")).expect("folder");
            std::fs::write(at, bytes).expect("fixture");
        }
    }
    let lower = |dir| Below {
        dir,
        modules: Default::default(),
        under: vec!["".into()],
        archive: None,
    };
    symlink(&a, &link).expect("lower alias");
    let absent = room.0.join("missing");
    let mut list = vec![lower(link.clone()), lower(absent.clone())];
    let held = StepReaders::pin(&mut list).expect("reader");
    assert_eq!(list.len(), 1);
    assert_eq!(held.name(&list[0].dir), link);
    let point_to = |where_: &Path| {
        let temp = room.0.join("new-alias");
        symlink(where_, &temp).expect("new alias");
        std::fs::rename(temp, &link).expect("move alias");
    };
    point_to(&b);
    symlink(&b, &absent).expect("first publication");
    assert!(!held.unchanged());
    for file in files {
        assert_eq!(list[0].bytes(file).expect("held read"), b"old");
        assert_eq!(
            lower(link.clone()).bytes(file).expect("new generation"),
            b"new"
        );
    }
    point_to(&a);
    assert!(!held.unchanged(), "one more input has appeared");
    std::fs::remove_file(&absent).expect("withdraw temporary publication");
    assert!(held.unchanged());
    assert!(crate::session::lock_step_for_write(&a).is_err());
    drop(held);
    assert!(crate::session::lock_step_for_write(&a).is_ok());
}

#[test]
fn public_check_with_and_entry_refuse_a_generation_changed_during_open() {
    let room = Room::new("linked-public-generation");
    let (old, record) = public_host_generation("linked-public-old", "z");
    // The part hides the body of k. Change the public interface too.
    let (new, _) =
        public_host_generation("linked-public-new", "s z\n\npub another : N\nanother = z");
    let sum = |archive: &Arc<dyn crate::session::Archive>| {
        use std::io::Read as _;
        let (_, mut reader) = archive.open(crate::session::FileBelow::Sum).expect("a sum");
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).expect("the complete sum");
        assert!(bytes.len() >= 32);
        bytes
    };
    assert_ne!(sum(&old), sum(&new));

    let clean = host_check_with(&room, "clean-check", old.clone(), record.clone());
    assert!(
        clean.accepted(),
        "positive check_with control failed: {:?}, declarations: {:?}",
        clean.stopped,
        clean
            .decls
            .iter()
            .map(|d| (&d.name, &d.status))
            .collect::<Vec<_>>(),
    );

    let gate = SwappingArchive::new(old.clone());
    let publisher = publish_while_sum_is_held(gate.clone(), new.clone(), false);
    let raced = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        host_check_with(&room, "raced-check", gate, record.clone())
    }));
    publisher.join().expect("generation published");
    let Err(failure) = raced else {
        panic!("check_with did not refuse a mixed generation")
    };
    let message = failure.downcast_ref::<String>().expect("session refusal");
    assert!(message.contains("changed during this check"), "{message}");

    let clean = host_entry_open(&room, "clean-entry", old.clone(), record.clone());
    assert!(clean.is_ok(), "{clean:?}");

    let gate = SwappingArchive::new(old);
    let publisher = publish_while_sum_is_held(gate.clone(), new, true);
    let opened = host_entry_open(&room, "raced-entry", gate, record);
    publisher.join().expect("partial publication exposed");
    let message = opened.expect_err("Entry::open must refuse an interrupted publication");
    assert!(
        message.contains("changed during this check") || message.contains("could not be read"),
        "{message}"
    );
}

#[test]
fn a_host_record_must_match_the_readers_mounted_source_tree() {
    use crate::interface::{Met, Witness, host_record, inputs::Inputs, taken};
    use crate::project::Project;
    use std::fs;

    let room = Room::new("linked-host-worktree");
    let project = |folder: &str, body: &str| {
        let home = room.0.join(folder);
        let file = home.join("antt-project.json");
        fs::create_dir_all(home.join("src")).unwrap();
        fs::write(&file, r#"{"name":"Aa"}"#).unwrap();
        fs::write(home.join("src/Lib.antt"), body).unwrap();
        Project::read(&file).unwrap()
    };
    let original = project("original", "pub T : Type 1\nT = Type 0\n");
    let changed = project("other", "pub T : Type 1\nT = Type 0 → Type 0\n");

    // The host gives the reader a sum and a record, without an archive
    // path. Both worktrees remain accessible throughout the check.
    let mut met = Met::default();
    met.inputs = Inputs::read(&original).unwrap();
    met.checked.set(["Aa".into()].into()).unwrap();
    met.lines.set(Default::default()).unwrap();
    met.texts.set(Default::default()).unwrap();
    let sum = [71; 32];
    let record = host_record("Aa", &sum, &met).unwrap();
    let below = Below {
        dir: room.0.join("step"),
        modules: ["Aa".into()].into(),
        under: Vec::new(),
        archive: None,
    };
    fs::create_dir_all(below.dir.join("carried")).unwrap();
    fs::write(below.dir.join("carried/sum"), sum).unwrap();
    let read = || {
        taken(
            &Taken::LinkedBy(vec![record.clone()]),
            std::iter::once(&below),
            String::new(),
            (
                &mut |_, _, _| None,
                Witness {
                    axioms: Vec::new(),
                    here: &mut |_| None,
                },
            ),
        )
        .expect("the original files and the host sum still agree")
    };
    let mut same = read();
    same.bind_mounts(&original).expect("unchanged worktree");
    same.inputs_unchanged().unwrap();
    let why = read()
        .bind_mounts(&changed)
        .expect_err("the other tree has different sources");
    assert!(
        why.contains("Aa") && why.contains("another source directory"),
        "{why}"
    );
    let alias = room.0.join("active");
    std::os::unix::fs::symlink(room.0.join("original/src"), &alias).unwrap();
    let mut reader = original.clone();
    reader.libraries[0] = crate::project::Library::of_files("Aa", &alias, Vec::new());
    let mut linked = read();
    linked
        .bind_mounts(&reader)
        .expect("an alias of the same source tree");
    fs::remove_file(&alias).unwrap();
    std::os::unix::fs::symlink(room.0.join("other/src"), &alias).unwrap();
    let why = linked
        .inputs_unchanged()
        .expect_err("the mount moved during the check");
    assert!(why.contains("another source directory"), "{why}");
}

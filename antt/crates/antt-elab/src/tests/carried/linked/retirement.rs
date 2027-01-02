// SPDX-License-Identifier: Apache-2.0

//! A host may open an entry or publish a plug-in's next step in a used cache.
//! Both must retire the previous parts before checking the edited text.

use super::*;
use std::os::unix::fs::PermissionsExt as _;

fn publish(room: &Room, text: &str) -> Result<LibraryChecked, String> {
    let handed = vec![("Aa", vec![("Aa.Top", text.to_string())])];
    step_if_it_opens(room, ("Aa", &["Aa.Top"]), handed, &[], true)
}

fn refused_while_read_only(room: &Room, run: impl FnOnce() -> Result<(), String>) {
    let dir = room.0.join("Aa");
    let before = files(&dir);
    assert!(dir.join("carried/sum").is_file());
    let probe = room.0.join("probe");
    std::fs::create_dir(&probe).expect("probe");
    std::fs::write(probe.join("a"), b"a").expect("test file");
    let read_only = std::fs::Permissions::from_mode(0o555);
    let initial = probe.metadata().expect("probe mode").permissions();
    std::fs::set_permissions(&probe, read_only.clone()).expect("read-only probe");
    let denied = std::fs::rename(probe.join("a"), probe.join("b"));
    std::fs::set_permissions(&probe, initial).expect("restore probe");
    if denied.is_ok() {
        eprintln!("INCONCLUSIVE: this account can rename entries in a read-only directory");
        return;
    }
    assert_eq!(
        denied.unwrap_err().kind(),
        std::io::ErrorKind::PermissionDenied
    );
    let initial = dir.metadata().expect("cache mode").permissions();
    std::fs::set_permissions(&dir, read_only).expect("read-only cache");
    let result = run();
    std::fs::set_permissions(&dir, initial).expect("restore cache");
    let why = result.expect_err("the previous generation is still in place");
    assert!(why.contains("cannot remove the old parts"), "{why}");
    assert!(before == files(&dir), "the failed check changed the cache");
}

#[test]
fn an_entry_refuses_old_parts_then_opens_after_retry() {
    use crate::session::entry::{Entry, ImportLine};
    let room = Room::new("retire-entry");
    let old = publish(&room, HEAD).expect("initial step");
    assert!(old.accepted(), "{}", brief(&old));
    drop(old);
    let open = || {
        let dir = room.0.join("Aa");
        antt_terms::with_large_stack(move |stack| {
            let mut modules = MemoryModules(Map::from_iter([("Lib".to_string(), LIB.to_string())]));
            let opts = CheckOptions {
                cache: Some(Cache { dir, threads: 0 }),
                ..CheckOptions::on(stack)
            };
            let imports = [ImportLine::new("Lib", Span::default())];
            Entry::open("Host", &imports, &mut modules, opts)
                .map(drop)
                .map_err(|why| format!("{why:?}"))
        })
    };
    refused_while_read_only(&room, open);
    open().expect("the same entry opens after a clean retry");
    assert!(!room.0.join("Aa/carried").exists());
}

#[test]
fn a_plugin_refuses_old_parts_then_publishes_the_edited_module() {
    let room = Room::new("retire-plugin");
    let old = publish(&room, HEAD).expect("initial step");
    assert!(old.accepted(), "{}", brief(&old));
    drop(old);
    let edited = format!("{HEAD}pub extra : N\nextra = z\n");
    refused_while_read_only(&room, || publish(&room, &edited).map(drop));
    let retry = publish(&room, &edited).expect("clean retry");
    assert!(retry.accepted(), "{}", brief(&retry));
    assert!(
        retry
            .module("Aa.Top")
            .expect("module")
            .decls
            .iter()
            .any(|d| d.name == "extra")
    );
    let fresh = Room::new("retire-fresh");
    let control = publish(&fresh, &edited).expect("independent publication");
    assert!(control.accepted(), "{}", brief(&control));
    assert!(files(&room.0.join("Aa/carried")) == files(&fresh.0.join("Aa/carried")));
}

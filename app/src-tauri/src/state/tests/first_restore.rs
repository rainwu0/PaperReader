use super::*;

#[test]
fn first_restore_private_and_shared_survive_restart() {
    for (shared, storage) in [(false, Storage::Private), (true, Storage::Shared)] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (_, zip, id) = other_device(root);
        let original = std::fs::read(&zip).unwrap();
        let i = info(root, shared);
        let st = state(root);
        let target = dir_of(storage, &i);
        assert_eq!(st.status(&i).unwrap().state, LibraryState::NotCreated);
        let settings = std::fs::read(root.join("settings.json")).unwrap();
        // 取消：除了準備目的地，沒有任何落地動作。
        st.prepare_restore(&i, None, Some(storage)).unwrap();
        assert!(!target.exists());
        assert_eq!(std::fs::read(root.join("settings.json")).unwrap(), settings);
        assert_eq!(st.storage(), None);
        let plan = st.prepare_restore(&i, None, Some(storage)).unwrap();
        let r = st.restore_prepared(&zip, &i, plan).unwrap();
        assert_eq!(r.new, target);
        assert_eq!(r.kind, ArchiveKind::Backup);
        assert!(r.old.is_none());
        assert!(r.report.manifest_mismatches.is_empty());
        assert_eq!(st.status(&i).unwrap().opening_id, Some(r.opening_id));
        drop(st);
        let next = state(root);
        let s = next.status(&i).unwrap();
        assert_eq!(s.state, LibraryState::Ready);
        assert_eq!(s.storage, Some(storage));
        assert_eq!(next.library_dir(), None);
        assert_eq!(library_id(&next), id);
        assert_eq!(next.with_lib(|l| Ok(l.list_papers().len())).unwrap(), 1);
        assert_eq!(std::fs::read(&zip).unwrap(), original);
        assert!(
            !root
                .join(if shared { "private" } else { "Documents" })
                .exists()
        );
    }
}

#[test]
fn first_restore_rejects_invalid_and_sync_without_creating_a_library() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path();
    let st = state(root);
    let i = info(root, false);
    let (sync, _, _) = other_device(root);
    let bad = root.join("bad.zip");
    std::fs::write(&bad, b"not a zip").unwrap();
    for (file, err) in [
        (bad, ErrorKind::NotBackupFile),
        (sync, ErrorKind::RestoreGotSyncPackage),
    ] {
        let plan = st
            .prepare_restore(&i, None, Some(Storage::Private))
            .unwrap();
        assert_eq!(st.restore_prepared(&file, &i, plan).unwrap_err().kind, err);
        assert!(!root.join("private").exists());
        assert!(!root.join("Documents").exists());
        assert_eq!(st.status(&i).unwrap().state, LibraryState::NotCreated);
        assert_eq!(st.storage(), None);
    }
}

#[test]
fn first_restore_will_not_reuse_existing_data_or_fall_back() {
    for f in ["library.json", "hidden.txt", "nested/data"] {
        let d = tempfile::tempdir().unwrap();
        let r = d.path();
        let st = state(r);
        let i = info(r, false);
        let (_, zip, _) = other_device(r);
        let dest = dir_of(Storage::Private, &i);
        let marker = dest.join(f);
        let plan = st
            .prepare_restore(&i, None, Some(Storage::Private))
            .unwrap();
        std::fs::create_dir_all(marker.parent().unwrap()).unwrap();
        std::fs::write(&marker, b"keep").unwrap();
        assert!(
            st.prepare_restore(&i, None, Some(Storage::Private))
                .is_err()
        );
        assert_eq!(
            st.restore_prepared(&zip, &i, plan).unwrap_err().kind,
            ErrorKind::StaleLibrary
        );
        assert_eq!(std::fs::read(marker).unwrap(), b"keep");
        assert_eq!(
            std::fs::read_dir(dest.parent().unwrap()).unwrap().count(),
            1
        );
        assert_eq!(st.storage(), None);
        assert!(st.open_library_root().is_none());
    }
}

#[test]
fn first_restore_rechecks_permission_root_and_existence_at_commit() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let st = state(r);
    let (_, zip, _) = other_device(r);
    let (local, shared) = (info(r, false), info(r, true));
    assert!(st.prepare_restore(&local, None, None).is_err());
    assert!(
        st.prepare_restore(&local, None, Some(Storage::Shared))
            .is_err()
    );
    assert!(
        st.prepare_restore(&shared, None, Some(Storage::Private))
            .is_err()
    );
    let mut moved = local.clone();
    moved.private_dir = r.join("different").display().to_string();
    for (before, choice, after) in [
        (&shared, Storage::Shared, &local),
        (&local, Storage::Private, &shared),
        (&local, Storage::Private, &moved),
    ] {
        let plan = st.prepare_restore(before, None, Some(choice)).unwrap();
        assert!(st.restore_prepared(&zip, after, plan).is_err());
        assert_eq!(st.storage(), None);
    }
    assert!(!r.join("Documents").exists());
    assert!(!r.join("private").exists());
    assert!(!r.join("different").exists());
    let plan = st
        .prepare_restore(&local, None, Some(Storage::Private))
        .unwrap();
    let private = dir_of(Storage::Private, &local);
    std::fs::create_dir_all(&private).unwrap();
    assert!(st.restore_prepared(&zip, &local, plan).is_err());
    assert_eq!(std::fs::read_dir(&private).unwrap().count(), 0);
    let approved = st
        .prepare_restore(&local, None, Some(Storage::Private))
        .unwrap();
    assert_eq!(
        st.restore_prepared(&zip, &local, approved).unwrap().new,
        private
    );
}

#[test]
fn first_restore_never_substitutes_for_lost_access_missing_or_recovered_settings() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let shared = info(r, true);
    let local = info(r, false);
    let st = state(r);
    let old = st.create(Storage::Shared, &shared).unwrap();
    let denied = state(r);
    assert_eq!(
        denied.status(&local).unwrap().state,
        LibraryState::AccessLost
    );
    assert!(
        denied
            .prepare_restore(&local, None, Some(Storage::Private))
            .is_err()
    );
    assert!(
        st.prepare_restore(&local, old.opening_id.as_deref(), None)
            .is_err()
    );
    assert!(!r.join("private").exists());
    std::fs::rename(dir_of(Storage::Shared, &shared), r.join("moved")).unwrap();
    let missing = state(r);
    assert_eq!(
        missing.status(&shared).unwrap().state,
        LibraryState::Missing
    );
    assert!(
        missing
            .prepare_restore(&shared, None, Some(Storage::Shared))
            .is_err()
    );
    assert!(
        st.prepare_restore(&shared, old.opening_id.as_deref(), None)
            .is_err()
    );
    assert!(!dir_of(Storage::Shared, &shared).exists());
    assert!(r.join("moved/library.json").is_file());
    std::fs::write(r.join("settings.json"), b"broken").unwrap();
    let recovered = state(r);
    assert!(recovered.take_recovered());
    assert!(
        recovered
            .prepare_restore(&local, None, Some(Storage::Private))
            .is_err()
    );
}

#[test]
fn first_restore_does_not_retarget_after_open_or_same_path_reopen() {
    let d = tempfile::tempdir().unwrap();
    let r = d.path();
    let (_, zip, id) = other_device(r);
    let st = state(r);
    let i = info(r, false);
    let plan = st
        .prepare_restore(&i, None, Some(Storage::Private))
        .unwrap();
    let before = st.create(Storage::Private, &i).unwrap();
    let prior = library_id(&st);
    assert!(st.restore_prepared(&zip, &i, plan).is_err());
    assert_eq!(library_id(&st), prior);
    assert!(
        st.prepare_restore(&i, None, Some(Storage::Private))
            .is_err()
    );
    assert!(
        st.prepare_restore(&i, before.opening_id.as_deref(), Some(Storage::Private))
            .is_err()
    );
    let old = st
        .prepare_restore(&i, before.opening_id.as_deref(), None)
        .unwrap();
    let after = st.create(Storage::Private, &i).unwrap();
    assert_eq!(after.path, before.path);
    assert_ne!(after.opening_id, before.opening_id);
    assert!(st.restore_prepared(&zip, &i, old).is_err());
    assert_eq!(library_id(&st), prior);
    let current = st
        .prepare_restore(&i, after.opening_id.as_deref(), None)
        .unwrap();
    let replaced = st.restore_prepared(&zip, &i, current).unwrap();
    assert_eq!(replaced.new, dir_of(Storage::Private, &i));
    assert!(replaced.old.is_none());
    assert_eq!(library_id(&st), id);
    let current = st
        .prepare_restore(&i, Some(&replaced.opening_id), None)
        .unwrap();
    let beside = st.restore_prepared(&zip, &i, current).unwrap();
    assert_eq!(beside.old, Some(replaced.new.clone()));
    assert_ne!(beside.new, replaced.new);
    assert!(replaced.new.join("library.json").is_file());
}

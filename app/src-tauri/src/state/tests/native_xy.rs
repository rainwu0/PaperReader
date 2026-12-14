//! Isolated audit only. No UI, no picker, no network; the ZIP contains just our synthetic paper.
//! The write starts at the AppState::lib_for_opening boundary used by commands/reading.rs.
//! Real mutex, real state, real backup placement, real LocalLibrary writes and reopen.
use super::{AppState, ArchiveKind, LocalLibrary, Storage, added, info, state};
use crate::error::ErrorKind;
use paperreader_core::store::EventFilter;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex, TryLockError, mpsc};
use std::time::Duration;

const LIMIT: Duration = Duration::from_secs(30);
type Phase = &'static str;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Order {
    SameLibrary,
    WriteOwnsLock,
    OldAccepted,
    RestoreOwnsLock,
    SentAfterRestore,
}

#[derive(Clone)]
struct Probe {
    instance: usize,
    order: Order,
    history: Arc<Mutex<Vec<Phase>>>,
    reached: mpsc::SyncSender<Phase>,
    gate: Arc<Mutex<mpsc::Receiver<()>>>,
}

static PROBE: Mutex<Option<Probe>> = Mutex::new(None);

pub(in crate::state) fn mark(s: &AppState, phase: Phase) {
    let Some(p) = PROBE.lock().unwrap().clone() else {
        return;
    };
    if p.instance != Arc::as_ptr(&s.0) as usize {
        return;
    }
    let contested = matches!(
        (p.order, phase),
        (Order::WriteOwnsLock, "R.before_lock") | (Order::RestoreOwnsLock, "W.accepted")
    );
    if contested {
        assert!(
            matches!(s.0.lib.try_lock(), Err(TryLockError::WouldBlock)),
            "contended phase must see the other operation holding the real mutex"
        );
    }
    {
        let mut history = p.history.lock().unwrap();
        history.push(phase);
        if contested {
            history.push("verified_mutex_busy");
        }
        p.reached.try_send(phase).unwrap();
    }
    if matches!(
        (p.order, phase),
        (Order::WriteOwnsLock, "W.locked")
            | (Order::OldAccepted, "W.accepted")
            | (Order::RestoreOwnsLock, "R.locked")
    ) {
        p.gate
            .lock()
            .unwrap()
            .recv_timeout(LIMIT)
            .expect("bounded checkpoint");
    }
}

fn snapshot(l: &mut LocalLibrary, paper: &str, material: &str) -> Value {
    let (d, _) = l.get_paper(paper).unwrap();
    assert_eq!(d.id, paper);
    assert_eq!(d.materials[0].id, material);
    let progress = l.reading_progress(paper).unwrap();
    let events = l.read_events(&EventFilter::default()).unwrap();
    assert!(events.iter().all(|e| e.paper == paper));
    json!({
        "status": format!("{:?}", progress.status),
        "page": progress.position.map(|p| p.page),
        "last_read_at": progress.last_read_at,
        "continue": l.continue_reading(1),
        "history": crate::commands::reading::history_for_test(&events, paper),
        "events": events.iter().map(|e| json!({"id":e.id, "type":e.kind, "data":e.data})).collect::<Vec<_>>()
    })
}

fn count(v: &Value) -> usize {
    v["events"].as_array().unwrap().len()
}

mod ink;

// The installed probe belongs to just one test state at a time.
fn race<T: Send>(
    st: &AppState,
    order: Order,
    write: impl FnOnce() -> T + Send,
    restore: impl FnOnce() -> super::Placed + Send,
) -> (T, super::Placed, Vec<Phase>) {
    static SERIAL: Mutex<()> = Mutex::new(());
    let _case = SERIAL.lock().unwrap();
    let (tx, rx) = mpsc::sync_channel(32);
    let (release, pause) = mpsc::sync_channel(1);
    let history = Arc::new(Mutex::new(Vec::new()));
    *PROBE.lock().unwrap() = Some(Probe {
        instance: Arc::as_ptr(&st.0) as usize,
        order,
        reached: tx,
        history: history.clone(),
        gate: Arc::new(Mutex::new(pause)),
    });
    let wait = |expected: Phase| {
        while rx.recv_timeout(LIMIT).expect("missing phase") != expected {}
    };

    let (response, placed) = std::thread::scope(|threads| match order {
        // The write finishes first. Only then restore the earlier ZIP for independent readback.
        Order::SameLibrary => (write(), restore()),
        Order::SentAfterRestore => {
            let placed = restore();
            (write(), placed)
        }
        Order::WriteOwnsLock => {
            let w = threads.spawn(write);
            wait("W.locked");
            let r = threads.spawn(restore);
            wait("R.before_lock");
            release.send(()).unwrap();
            (w.join().unwrap(), r.join().unwrap())
        }
        Order::OldAccepted => {
            let w = threads.spawn(write);
            wait("W.accepted");
            let placed = restore();
            release.send(()).unwrap();
            (w.join().unwrap(), placed)
        }
        Order::RestoreOwnsLock => {
            let r = threads.spawn(restore);
            wait("R.locked");
            let w = threads.spawn(write);
            wait("W.accepted");
            release.send(()).unwrap();
            (w.join().unwrap(), r.join().unwrap())
        }
    });
    *PROBE.lock().unwrap() = None;
    let trace = history.lock().unwrap().clone();
    let at = |p: Phase| trace.iter().position(|step| *step == p).unwrap();
    assert!(at("W.accepted") < at("W.locked"));
    assert!(at("R.locked") < at("R.committed"));
    match order {
        Order::SameLibrary => assert!(at("W.response") < at("R.before_lock")),
        Order::SentAfterRestore => assert!(at("R.response") < at("W.accepted")),
        Order::WriteOwnsLock => assert!(at("W.locked") < at("R.locked")),
        Order::OldAccepted => {
            assert!(at("W.accepted") < at("R.before_lock") && at("R.response") < at("W.locked"))
        }
        Order::RestoreOwnsLock => {
            assert!(at("R.locked") < at("W.accepted") && at("R.committed") < at("W.locked"))
        }
    }
    (response, placed, trace)
}

fn exercise(order: Order, verb: &'static str) -> bool {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let i = info(root, false);
    let st = state(root);
    let original = st.create(Storage::Private, &i).unwrap().opening_id.unwrap();
    let (id, material) = st
        .with_lib(|l| {
            let id = added(l, b"%PDF-1.4 synthetic test fixture", "fixture.pdf")?;
            let (d, _) = l.get_paper(&id)?;
            Ok((id, d.materials[0].id.clone()))
        })
        .unwrap();
    let y0 = st.with_lib(|l| Ok(snapshot(l, &id, &material))).unwrap();
    let zip = root.join("older.zip");
    st.export_backup(&zip, &mut |_, _| {}).unwrap();
    let x0 = st
        .with_lib(|l| {
            l.record_position_with_left(&id, &material, 2, 0.25, None, None)?;
            Ok(snapshot(l, &id, &material))
        })
        .unwrap();
    assert_eq!(y0["status"], "Unread");
    assert_eq!(x0["page"], 2);
    assert_eq!(count(&x0), count(&y0) + 1);

    let write = || {
        let id = id.clone();
        let material = material.clone();
        let witness = st.clone();
        let response = tauri::async_runtime::block_on(st.lib_for_opening(
            verb,
            Some(original.clone()),
            move |l| {
                mark(&witness, "W.touch");
                let r = match verb {
                    "record_open" => l.record_open(&id, &material).map(|_| ()),
                    "set_read" => l.set_read(&id, true).map(|_| ()),
                    "record_position" => l
                        .record_position_with_left(&id, &material, 7, 0.5, None, None)
                        .map(|e| assert!(e.is_some())),
                    _ => unreachable!(),
                };
                mark(&witness, if r.is_ok() { "W.written" } else { "W.failed" });
                r
            },
        ));
        if response.is_err() {
            mark(&st, "W.rejected");
        }
        mark(&st, "W.response");
        response
    };
    let restore = || {
        let placed = st.place_archive(&zip, &i, None, false).unwrap();
        assert_eq!(placed.kind, ArchiveKind::Backup);
        assert_eq!(placed.report.manifest_mismatches.len(), 0);
        mark(&st, "R.response");
        placed
    };
    let (response, placed, trace) = race(&st, order, write, restore);
    if order == Order::WriteOwnsLock {
        let at = |p: Phase| trace.iter().position(|step| *step == p).unwrap();
        assert!(at("W.written") < at("R.locked"));
    }
    assert_ne!(placed.opening_id, original);
    assert_eq!(
        st.status(&i).unwrap().opening_id.as_ref(),
        Some(&placed.opening_id)
    );
    let old = placed.old.unwrap();
    assert_ne!(old, placed.new);
    let device = st.device_id();
    let in_memory = st.with_lib(|l| Ok(snapshot(l, &id, &material))).unwrap();
    drop(st);
    let x1 = snapshot(
        &mut LocalLibrary::open(&old, &device).unwrap(),
        &id,
        &material,
    );
    let y1 = snapshot(
        &mut LocalLibrary::open(&placed.new, &device).unwrap(),
        &id,
        &material,
    );
    assert_eq!(in_memory, y1);
    let control = matches!(order, Order::SameLibrary | Order::WriteOwnsLock);
    let control_pass = if control {
        response.is_ok()
            && count(&x1) == count(&x0) + 1
            && if verb == "record_open" {
                x1["history"].as_array().unwrap().len() == 1
                    && x1["history"][0]["page"].is_null()
                    && x1["history"][0]["paper_id"] == id
                    && x1["history"][0]["t"] == x1["last_read_at"]
                    && x1["page"] == 2
                    && x1["continue"] == json!([id])
            } else if verb == "set_read" {
                x1["status"] == "Read"
            } else {
                x1["page"] == 7
            }
    } else {
        matches!(&response,Err(e) if e.kind == ErrorKind::StaleLibrary)
            && !trace.contains(&"W.touch")
            && x1 == x0
    };
    let safe = y0 == y1 && control_pass;
    println!(
        "NATIVE_XY {}",
        json!({
            "verb":verb, "order":format!("{order:?}"), "trace":trace, "response_ok":response.is_ok(), "error":response.as_ref().err().map(|e|e.kind),
            "same_paper_and_material_verified":true,"X_delta":(count(&x1) as isize - count(&x0) as isize),"Y_delta":(count(&y1) as isize - count(&y0) as isize), "X_before":x0, "Y_backup":y0,
            "X_reopened":x1, "Y_reopened":y1, "safe":safe
        })
    );
    safe
}

#[test]
fn native_xy_cross_library() {
    let mut unsafe_cases = Vec::new();
    for verb in ["set_read", "record_position", "record_open"] {
        for order in [
            Order::SameLibrary,
            Order::WriteOwnsLock,
            Order::OldAccepted,
            Order::RestoreOwnsLock,
            Order::SentAfterRestore,
        ] {
            if !exercise(order, verb) {
                unsafe_cases.push((verb, order));
            }
        }
    }
    assert!(
        unsafe_cases.is_empty(),
        "cross-library invariant failed: {unsafe_cases:?}"
    );
}

#[test]
fn native_xy_generations() {
    let dir = tempfile::tempdir().unwrap();
    let i = info(dir.path(), false);
    let st = state(dir.path());
    assert!(st.status(&i).unwrap().opening_id.is_none());
    let first = st.create(Storage::Private, &i).unwrap();
    let opening = first.opening_id.clone().unwrap();
    let (paper, mat) = st
        .with_lib(|l| {
            let id = added(l, b"%PDF-1.4 second fixture", "fixture.pdf")?;
            let (d, _) = l.get_paper(&id)?;
            Ok((id, d.materials[0].id.clone()))
        })
        .unwrap();
    let snapshot_now = || st.with_lib(|l| Ok(snapshot(l, &paper, &mat))).unwrap();
    let open_at = |token: Option<&str>| {
        tauri::async_runtime::block_on(crate::commands::reading::record_open_at(
            &st,
            token.map(str::to_string),
            paper.clone(),
            mat.clone(),
        ))
    };
    let reject = |token: Option<&str>| {
        let before_open = snapshot_now();
        assert_eq!(open_at(token).unwrap_err().kind, ErrorKind::StaleLibrary);
        assert_eq!(before_open, snapshot_now());
        for command in ["set_read", "record_position"] {
            let before = snapshot_now();
            let err = tauri::async_runtime::block_on(st.lib_for_opening(
                command,
                token.map(str::to_string),
                |_| -> Result<(), super::LibError> { panic!("rejected operation touched library") },
            ))
            .unwrap_err();
            assert_eq!(err.kind, ErrorKind::StaleLibrary);
            assert_eq!(before, snapshot_now());
        }
    };
    let write_all = |token: &str| {
        let id = paper.clone();
        let m = mat.clone();
        let before = count(&snapshot_now());
        open_at(Some(token)).unwrap();
        let opened = snapshot_now();
        assert_eq!(opened["status"], "Reading");
        assert!(opened["page"].is_null());
        assert_eq!(opened["continue"], json!([]));
        assert_eq!(opened["history"].as_array().unwrap().len(), 1);
        assert_eq!(opened["history"][0]["paper_id"], paper);
        assert!(opened["history"][0]["page"].is_null());
        assert_eq!(opened["history"][0]["t"], opened["last_read_at"]);
        tauri::async_runtime::block_on(st.lib_for_opening(
            "record_position",
            Some(token.to_string()),
            move |l| l.record_position_with_left(&id, &m, 8, 0.25, None, None),
        ))
        .unwrap()
        .unwrap();
        let positioned = snapshot_now();
        assert_eq!(positioned["continue"], json!([paper]));
        assert_eq!(positioned["history"][0]["page"], 8);
        let id = paper.clone();
        tauri::async_runtime::block_on(st.lib_for_opening(
            "set_read",
            Some(token.to_string()),
            move |l| l.set_read(&id, true),
        ))
        .unwrap();
        let current = snapshot_now();
        assert_eq!(current["page"], 8);
        assert_eq!(current["status"], "Read");
        assert_eq!(count(&current), before + 3);
        assert_eq!(current["continue"], json!([]));
        assert_eq!(current["history"], positioned["history"]);
        println!(
            "NATIVE_OPEN {}",
            json!({"opened":opened,"positioned":positioned,"marked":current})
        );
    };
    assert_eq!(st.status(&i).unwrap().opening_id, first.opening_id);
    reject(None);
    reject(Some(""));
    println!(
        "NATIVE_EXTRA no_library_then_open refresh_stable missing_and_empty_rejected_before_touch"
    );
    let zip = dir.path().join("prior.zip");
    st.export_backup(&zip, &mut |_, _| {}).unwrap();
    let invalid = dir.path().join("invalid.zip");
    std::fs::write(&invalid, b"invalid archive").unwrap();
    assert!(st.place_archive(&invalid, &i, None, false).is_err());
    assert_eq!(st.status(&i).unwrap().opening_id, first.opening_id);
    println!("NATIVE_EXTRA rejected_archive_retains_opening");
    let second = st.create(Storage::Private, &i).unwrap();
    assert_eq!(second.path, first.path);
    assert_ne!(second.opening_id, first.opening_id);
    let x = second.opening_id.as_deref().unwrap();
    reject(Some(&opening));
    write_all(x);
    println!("NATIVE_EXTRA same_path_and_ids_reopen_changes_opening old_rejected new_all_ok");
    // Capture X work here, but submit it to the real worker only AFTER Y is installed.
    let old_job = || reject(Some(x));
    let restored = st.place_archive(&zip, &i, None, false).unwrap();
    let y = st.status(&i).unwrap();
    assert_eq!(y.opening_id.as_ref(), Some(&restored.opening_id));
    assert_ne!(y.opening_id, second.opening_id);
    assert_eq!(snapshot_now()["status"], "Unread");
    old_job();
    write_all(&restored.opening_id);
    println!("NATIVE_EXTRA receipt_matches_status jobs_sent_after_Y_rejected Y_all_ok");
    let y_after = snapshot_now();
    let again = st.create(Storage::Private, &i).unwrap();
    assert_eq!(again.path, first.path);
    assert_ne!(again.opening_id, first.opening_id);
    assert_ne!(again.opening_id, second.opening_id);
    assert_ne!(again.opening_id, y.opening_id);
    reject(Some(&opening));
    old_job();
    reject(Some(&restored.opening_id));
    assert_eq!(snapshot_now()["page"], 8);
    assert_eq!(
        snapshot(
            &mut LocalLibrary::open(&restored.new, &st.device_id()).unwrap(),
            &paper,
            &mat
        ),
        y_after
    );
    println!(
        "NATIVE_EXTRA ABA_three_prior_tokens_rejected_at_original_path restored_Y_disk_matches"
    );
}

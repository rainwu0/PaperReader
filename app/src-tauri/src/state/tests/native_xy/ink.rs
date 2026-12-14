//! Real ink command workers and local ZIP/restore, without a WebView.
//! Y has the same paper and material IDs; even its original stroke IDs match.
use super::{AppState, LocalLibrary, Order, Storage, added, info, json, mark, race, state};
use crate::commands::ink::{
    StrokeInput, add_stroke_at, clear_ink_page_at, delete_stroke_at, read_ink_at,
};
use crate::error::{ApiResult, ErrorKind};
use paperreader_core::ink::InkFile;
use serde_json::Value;
use tauri::async_runtime::block_on;

const VERBS: [&str; 4] = ["add_stroke", "delete_stroke", "clear_ink_page", "read_ink"];

struct Page {
    paper: String,
    material: String,
}

impl Page {
    fn draft(&self, x: f64) -> StrokeInput {
        StrokeInput {
            material: self.material.clone(),
            page_index: 0,
            color: "#124488".into(),
            width: 2.0,
            opacity: 1.0,
            points: vec![[x, 1.0], [x, 3.0]],
        }
    }

    fn on_disk(&self, lib: &LocalLibrary) -> InkFile {
        lib.read_ink(&self.paper).unwrap().0
    }

    fn read(&self, st: &AppState) -> InkFile {
        st.with_lib(|l| Ok(self.on_disk(l))).unwrap()
    }

    fn run(
        &self,
        st: &AppState,
        opening: Option<&str>,
        verb: &str,
        stroke: &str,
    ) -> ApiResult<Value> {
        let token = opening.map(str::to_owned);
        let id = self.paper.clone();
        match verb {
            "read_ink" => block_on(read_ink_at(st, token, id)).map(|doc| json!(doc)),
            "add_stroke" => {
                block_on(add_stroke_at(st, token, id, self.draft(20.0))).map(|s| json!(s))
            }
            "delete_stroke" => {
                block_on(delete_stroke_at(st, token, id, stroke.into())).map(|_| Value::Null)
            }
            "clear_ink_page" => {
                block_on(clear_ink_page_at(st, token, id, self.material.clone(), 0))
                    .map(|_| Value::Null)
            }
            _ => unreachable!(),
        }
    }
}

fn seed(st: &AppState) -> Page {
    st.with_lib(|l| {
        let paper = added(l, b"%PDF-1.4 synthetic ink", "fixture.pdf")?;
        let material = l.get_paper(&paper)?.0.materials[0].id.clone();
        let page = Page { paper, material };
        let (_, t) = l.add_stroke(&page.paper, page.draft(10.0).into(), None)?;
        l.add_stroke(&page.paper, page.draft(40.0).into(), Some(&t))?;
        Ok(page)
    })
    .unwrap()
}

fn case(verb: &str, order: Order) -> bool {
    let dir = tempfile::tempdir().unwrap();
    let i = info(dir.path(), false);
    let st = state(dir.path());
    let x = st.create(Storage::Private, &i).unwrap().opening_id.unwrap();
    let page = seed(&st);
    let zip = dir.path().join("older.zip");
    let y0 = page.read(&st);
    st.export_backup(&zip, &mut |_, _| {}).unwrap();
    let stroke = &y0.strokes[0].id;
    // An X clear and the first redraw have already committed. Other verbs
    // use a third stroke instead, retaining the same ID as Y for delete.
    if verb == "add_stroke" {
        page.run(&st, Some(&x), "delete_stroke", &y0.strokes[1].id)
            .unwrap();
        page.run(&st, Some(&x), "add_stroke", stroke).unwrap();
        assert_eq!(page.read(&st).strokes[1].points, page.draft(20.0).points);
        page.run(&st, Some(&x), "clear_ink_page", stroke).unwrap();
    }
    let first = if verb == "add_stroke" { 10.0 } else { 30.0 };
    block_on(add_stroke_at(
        &st,
        Some(x.clone()),
        page.paper.clone(),
        page.draft(first),
    ))
    .unwrap();
    let x0 = page.read(&st);
    assert_eq!(x0.strokes.len(), if verb == "add_stroke" { 1 } else { 3 });
    assert_ne!(x0, y0);
    let (result, placed, trace) = race(
        &st,
        order,
        || {
            let response = page.run(&st, Some(&x), verb, stroke);
            if response.is_err() {
                mark(&st, "W.rejected");
            }
            mark(&st, "W.response");
            response
        },
        || {
            let placed = st.place_archive(&zip, &i, None, false).unwrap();
            assert!(placed.report.manifest_mismatches.is_empty());
            mark(&st, "R.response");
            placed
        },
    );
    assert_ne!(placed.opening_id, x);
    assert_eq!(
        st.status(&i).unwrap().opening_id.as_ref(),
        Some(&placed.opening_id)
    );
    let device = st.device_id();
    let now = page.read(&st);
    drop(st);
    let x1 = page.on_disk(&LocalLibrary::open(&placed.old.unwrap(), &device).unwrap());
    let y1 = page.on_disk(&LocalLibrary::open(&placed.new, &device).unwrap());
    assert_eq!(now, y1);
    let control = matches!(order, Order::SameLibrary | Order::WriteOwnsLock);
    let safe = y1 == y0
        && if control {
            result.is_ok()
                && trace.contains(&"W.before_data")
                && match verb {
                    "read_ink" => x1 == x0 && result.as_ref().unwrap() == &json!(x0),
                    "add_stroke" => {
                        x1.strokes.len() == 2
                            && x1.strokes[0] == x0.strokes[0]
                            && x1.strokes[1].points == page.draft(20.0).points
                            && json!(x1.strokes[1]) == *result.as_ref().unwrap()
                    }
                    "clear_ink_page" => x1.strokes.is_empty(),
                    "delete_stroke" => x1.strokes == x0.strokes[1..],
                    _ => unreachable!(),
                }
        } else {
            matches!(&result, Err(e) if e.kind == ErrorKind::StaleLibrary)
                && !trace.contains(&"W.before_data")
                && x1 == x0
        };
    println!(
        "NATIVE_INK {}",
        json!({"verb":verb, "order":format!("{order:?}"), "trace":trace, "error":result.as_ref().err().map(|e|e.kind),"returned":result.as_ref().ok(),"X_before":x0,"Y_backup":y0,"X_reopened":x1,"Y_reopened":y1,"safe":safe})
    );
    safe
}

#[test]
fn native_xy_ink_cross_library() {
    let mut unsafe_cases = Vec::new();
    for verb in VERBS {
        for order in [
            Order::SameLibrary,
            Order::WriteOwnsLock,
            Order::OldAccepted,
            Order::RestoreOwnsLock,
            Order::SentAfterRestore,
        ] {
            if !case(verb, order) {
                unsafe_cases.push((verb, order));
            }
        }
    }
    assert!(
        unsafe_cases.is_empty(),
        "ink isolation failed: {unsafe_cases:?}"
    );
}

#[test]
fn native_xy_ink_generations() {
    let dir = tempfile::tempdir().unwrap();
    let i = info(dir.path(), false);
    let st = state(dir.path());
    let a = st.create(Storage::Private, &i).unwrap();
    let page = seed(&st);
    let zip = dir.path().join("older.zip");
    st.export_backup(&zip, &mut |_, _| {}).unwrap();
    let seed_doc = page.read(&st);
    let stroke = &seed_doc.strokes[0].id;
    let reject = |token: Option<&str>| {
        let before = page.read(&st);
        for verb in VERBS {
            let res = page.run(&st, token, verb, stroke);
            assert_eq!(res.unwrap_err().kind, ErrorKind::StaleLibrary);
            assert_eq!(page.read(&st), before);
        }
    };
    let use_all = |id: &str| {
        let run = |verb: &str| page.run(&st, Some(id), verb, stroke).unwrap();
        assert_eq!(run("read_ink"), json!(seed_doc));
        run("delete_stroke");
        assert_eq!(page.read(&st).strokes, seed_doc.strokes[1..]);
        run("clear_ink_page");
        assert!(page.read(&st).strokes.is_empty());
        let saved = run("add_stroke");
        let doc = page.read(&st);
        assert_eq!(doc.strokes.len(), 1);
        assert_eq!(json!(doc.strokes[0]), saved);
        assert_eq!(doc.strokes[0].points, page.draft(20.0).points);
        assert_eq!(run("read_ink"), json!(doc));
        doc
    };
    assert_eq!(st.status(&i).unwrap().opening_id, a.opening_id);
    reject(None);
    reject(Some(""));
    let b = st.create(Storage::Private, &i).unwrap();
    assert_eq!(a.path, b.path);
    assert_ne!(a.opening_id, b.opening_id);
    reject(a.opening_id.as_deref());
    let x1 = use_all(b.opening_id.as_deref().unwrap());
    let y = st.place_archive(&zip, &i, None, false).unwrap();
    assert_eq!(
        st.status(&i).unwrap().opening_id.as_ref(),
        Some(&y.opening_id)
    );
    reject(b.opening_id.as_deref());
    let y1 = use_all(&y.opening_id);
    let back = st.create(Storage::Private, &i).unwrap();
    assert_eq!(back.path, a.path);
    for old in [
        a.opening_id.as_deref(),
        b.opening_id.as_deref(),
        Some(y.opening_id.as_str()),
    ] {
        assert_ne!(old, back.opening_id.as_deref());
        reject(old);
    }
    assert_eq!(page.read(&st), x1);
    let new_x = page
        .run(&st, back.opening_id.as_deref(), "read_ink", stroke)
        .unwrap();
    assert_eq!(new_x, json!(x1));
    let device = st.device_id();
    drop(st);
    assert_eq!(
        page.on_disk(&LocalLibrary::open(&y.old.unwrap(), &device).unwrap()),
        x1
    );
    assert_eq!(
        page.on_disk(&LocalLibrary::open(&y.new, &device).unwrap()),
        y1
    );
    println!(
        "NATIVE_INK_GENERATIONS {}",
        json!({"initial":seed_doc,"X2":x1,"Y":y1,"missing_empty_rejected":true,"status_stable":true,"same_path_rejected":true,"aba_rejected":true})
    );
}

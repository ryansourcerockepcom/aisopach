use super::*;

const XLSX: &[u8] = include_bytes!("../fixtures/production.xlsx");
const DOCX: &[u8] = include_bytes!("../fixtures/report.docx");
const BUNDLE: &[u8] = include_bytes!("../fixtures/bundle.zip");
const PHZ: &[u8] = include_bytes!("../fixtures/project.phz");

fn limits() -> ImportLimits {
    ImportLimits {
        max_rows: 250_000,
        max_bytes: 50_000_000,
    }
}
fn none(_: &str) -> Option<Remembered> {
    None
}

#[test]
fn files_are_known_by_their_bytes_not_their_names() {
    assert_eq!(sniff("renamed.csv", XLSX), FileKind::Xlsx);
    assert_eq!(sniff("x.bin", DOCX), FileKind::Docx);
    assert_eq!(sniff("x", b"%PDF-1.7\n..."), FileKind::Pdf);
    assert_eq!(sniff("x.txt", b"\x89PNG\r\n\x1a\n...."), FileKind::Image);
    assert_eq!(sniff("project.phz", PHZ), FileKind::PhzProject);
    assert_eq!(sniff("bundle.zip", BUNDLE), FileKind::Zip);
    let mut mdb = vec![0, 1, 0, 0];
    mdb.extend_from_slice(b"Standard ACE DB\0");
    mdb.extend_from_slice(&[0; 32]);
    assert_eq!(sniff("ARIES.accdb", &mdb), FileKind::AccessDb);
    assert_eq!(sniff("a.dat", b"a\tb\tc\n1\t2\t3\n"), FileKind::Tsv);
    assert_eq!(sniff("a.dat", b"a,b,c\n1,2,3\n"), FileKind::Csv);
    assert_eq!(sniff("notes", b"Just some notes."), FileKind::Text);
    assert_eq!(sniff("x", &[0, 159, 146, 150, 0, 0, 1]), FileKind::Unknown);
}

#[test]
fn a_workbook_reads_every_sheet_and_the_detector_maps_the_production_one() {
    let f = read("production.xlsx", XLSX, Limits::default());
    assert_eq!(f.route, Route::Rows);
    let names: Vec<&str> = f.sheets.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, ["Cover", "Production"], "the empty sheet is dropped");
    let prod = &f.sheets[1];
    assert_eq!(prod.rows[0][1], "API Number");
    assert_eq!(prod.rows[1][6], "1200");
    let a = analyze(&f, limits(), &none);
    let p = &a
        .iter()
        .find(|(_, s)| s.sheet == "Production")
        .unwrap()
        .1
        .analyzed;
    assert_eq!(p.status, engine::parse::ImportStatus::Ready);
    let ex = p.extracted.as_ref().unwrap();
    assert_eq!(ex.keys[0].api, "4232941234");
    // The date cells arrive as spreadsheet serials and the month parser reads them.
    assert_eq!(ex.production[0].month, "2025-01");
    assert_eq!(ex.production[1].month, "2025-02");
}

#[test]
fn a_word_file_gives_its_text_to_the_assist_service_and_its_tables_as_sheets() {
    let f = read("report.docx", DOCX, Limits::default());
    assert_eq!(f.route, Route::Document);
    assert!(
        f.text
            .as_deref()
            .unwrap()
            .contains("Reserve report summary & notes")
    );
    assert_eq!(f.sheets.len(), 1);
    assert_eq!(f.sheets[0].rows[1], ["PDP", "120.5", "3,400"]);
}

#[test]
fn an_archive_is_opened_and_each_entry_read() {
    let f = read("bundle.zip", BUNDLE, Limits::default());
    assert_eq!(f.route, Route::Archive);
    let kinds: Vec<(String, FileKind)> = f
        .children
        .iter()
        .map(|c| (c.name.clone(), c.kind))
        .collect();
    assert!(kinds.contains(&("data/production.xlsx".into(), FileKind::Xlsx)));
    assert!(kinds.contains(&("data/report.docx".into(), FileKind::Docx)));
    assert!(kinds.contains(&("data/readme.txt".into(), FileKind::Text)));
    assert!(kinds.contains(&("data/wells.csv".into(), FileKind::Csv)));
    let ready = analyze(&f, limits(), &none)
        .iter()
        .filter(|(_, s)| s.analyzed.status == engine::parse::ImportStatus::Ready)
        .count();
    assert_eq!(ready, 2, "the Production sheet and the CSV");
}

#[test]
fn native_databases_are_recognised_and_held_with_a_way_forward() {
    let f = read("project.phz", PHZ, Limits::default());
    assert_eq!(f.route, Route::NativeDb);
    assert!(f.note.unwrap().contains("CSV or Excel"));
}

#[test]
fn limits_refuse_whole_never_truncate() {
    let small = Limits {
        max_bytes: 100,
        ..Limits::default()
    };
    let f = read("production.xlsx", XLSX, small);
    assert_eq!(f.route, Route::Refused);
    let rows = Limits {
        max_rows: 1,
        ..Limits::default()
    };
    let f = read("a.csv", b"a,b\n1,2\n3,4\n", rows);
    assert_eq!(f.route, Route::Refused);
    assert_eq!(read("e", b"", Limits::default()).route, Route::Refused);
    let tight = Limits {
        max_archive_bytes: 1000,
        ..Limits::default()
    };
    assert_eq!(read("bundle.zip", BUNDLE, tight).route, Route::Refused);
}

#[test]
fn text_in_other_encodings_is_read() {
    let mut u16 = vec![0xFF, 0xFE];
    for c in "a,b\n1,2\n".encode_utf16() {
        u16.extend_from_slice(&c.to_le_bytes());
    }
    let f = read("x.csv", &u16, Limits::default());
    assert_eq!(f.kind, FileKind::Csv);
    assert_eq!(f.sheets[0].rows[1], ["1", "2"]);
    let f = read("x.csv", b"name,city\nJos\xe9,Odessa\n", Limits::default());
    assert_eq!(f.sheets[0].rows[1][0], "Jos\u{e9}");
}

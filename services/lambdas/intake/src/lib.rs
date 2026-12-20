//! "Drop everything at once." Each uploaded file is identified from its bytes, never from its name alone, then
//! routed:
//!
//! | Route        | Files                                                        | What happens                         |
//! |--------------|--------------------------------------------------------------|--------------------------------------|
//! | `Rows`       | CSV, TSV, XLSX, XLSM, XLSB, XLS, ODS, Word tables            | Read here into row grids, then the   |
//! |              |                                                              | engine's column detector maps them   |
//! | `Document`   | PDF, Word text, images, plain text                           | Handed to the assist service (Claude)|
//! |              |                                                              | to extract, with citations, for the  |
//! |              |                                                              | user to confirm before anything runs |
//! | `NativeDb`   | ARIES Access databases (.mdb/.accdb), .phz/.phd projects     | Recognised and held; read by the     |
//! |              |                                                              | native reader (a later phase)        |
//! | `Archive`    | Any other ZIP                                                | Opened and each entry read in turn   |
//! | `Refused`    | Anything else, or over a limit                               | Refused whole, with the reason       |
//!
//! Pure: bytes in, data out. Nothing in a file is executed, macros included.

use std::io::{Cursor, Read};

use calamine::{Data, Reader, open_workbook_auto_from_rs};
use engine::parse::{Analyzed, ImportLimits, Remembered, analyze_rows};
use regex_lite::Regex;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileKind {
    Csv,
    Tsv,
    Text,
    Xlsx,
    Xlsb,
    Xls,
    Ods,
    Docx,
    /// A legacy binary Word or other OLE file calamine cannot open as a workbook.
    OleDocument,
    Pdf,
    Image,
    /// ARIES keeps its projects in Microsoft Access databases.
    AccessDb,
    /// A .phz project: a ZIP holding the .phd (Access) database.
    PhzProject,
    Zip,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Route {
    Rows,
    Document,
    NativeDb,
    Archive,
    Refused,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Sheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct IntakeFile {
    pub name: String,
    pub kind: FileKind,
    pub route: Route,
    pub bytes: usize,
    /// Row grids for the column detector.
    pub sheets: Vec<Sheet>,
    /// Plain text for the assist service (Word body, a text file).
    pub text: Option<String>,
    /// The entries of an archive, each read the same way.
    pub children: Vec<IntakeFile>,
    pub note: Option<String>,
}

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Per file, and per archive entry once inflated.
    pub max_bytes: usize,
    pub max_rows: usize,
    pub max_archive_entries: usize,
    /// All entries of one archive together, inflated. Guards against ZIP bombs.
    pub max_archive_bytes: usize,
}
impl Default for Limits {
    fn default() -> Self {
        Limits {
            max_bytes: 50 * 1024 * 1024,
            max_rows: 250_000,
            max_archive_entries: 500,
            max_archive_bytes: 500 * 1024 * 1024,
        }
    }
}

fn file(name: &str, kind: FileKind, route: Route, bytes: usize) -> IntakeFile {
    IntakeFile {
        name: name.to_string(),
        kind,
        route,
        bytes,
        sheets: vec![],
        text: None,
        children: vec![],
        note: None,
    }
}
fn refused(name: &str, bytes: usize, why: impl Into<String>) -> IntakeFile {
    IntakeFile {
        note: Some(why.into()),
        ..file(name, FileKind::Unknown, Route::Refused, bytes)
    }
}

const OLE: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

fn ext(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default()
}

fn zip_names(bytes: &[u8]) -> Option<Vec<String>> {
    let z = zip::ZipArchive::new(Cursor::new(bytes)).ok()?;
    Some(
        z.file_names()
            .filter_map(|n| n.ok().map(|n| n.into_owned()))
            .collect(),
    )
}

/// What a file is, from its bytes. The name only breaks a tie the bytes cannot (a Jet database is the same
/// format whichever program wrote it).
pub fn sniff(name: &str, bytes: &[u8]) -> FileKind {
    let e = ext(name);
    if bytes.starts_with(b"%PDF-") {
        return FileKind::Pdf;
    }
    if bytes.starts_with(b"\x89PNG")
        || bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || bytes.starts_with(b"II*\0")
        || bytes.starts_with(b"MM\0*")
        || bytes.starts_with(b"GIF8")
        || (bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
    {
        return FileKind::Image;
    }
    if bytes.len() > 20
        && (&bytes[4..19] == b"Standard Jet DB" || &bytes[4..19] == b"Standard ACE DB")
    {
        return if e == "phd" {
            FileKind::PhzProject
        } else {
            FileKind::AccessDb
        };
    }
    if bytes.starts_with(&OLE) {
        return FileKind::Xls; // confirmed or demoted to OleDocument when read
    }
    if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") {
        let names = zip_names(bytes).unwrap_or_default();
        let has = |n: &str| names.iter().any(|x| x == n);
        if has("xl/workbook.xml") {
            return FileKind::Xlsx;
        }
        if has("xl/workbook.bin") {
            return FileKind::Xlsb;
        }
        if has("word/document.xml") {
            return FileKind::Docx;
        }
        if has("content.xml") && has("mimetype") {
            return FileKind::Ods;
        }
        if e == "phz"
            || names
                .iter()
                .any(|n| n.to_ascii_lowercase().ends_with(".phd"))
        {
            return FileKind::PhzProject;
        }
        return FileKind::Zip;
    }
    match decode_text(bytes) {
        Some(t) if !t.contains('\0') => {
            let head: String = t.lines().take(20).collect::<Vec<_>>().join("\n");
            let (tabs, commas) = (head.matches('\t').count(), head.matches(',').count());
            if tabs > 0 && tabs >= commas {
                FileKind::Tsv
            } else if commas > 0
                && (e == "csv" || head.lines().filter(|l| l.contains(',')).count() > 1)
            {
                FileKind::Csv
            } else {
                FileKind::Text
            }
        }
        _ => FileKind::Unknown,
    }
}

/// UTF-8 (with or without a byte-order mark), UTF-16 with a mark, or Windows-1252 when it is plainly text.
fn decode_text(bytes: &[u8]) -> Option<String> {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8(rest.to_vec()).ok();
    }
    let utf16 = |le: bool, b: &[u8]| {
        let units: Vec<u16> = b
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| {
                if le {
                    u16::from_le_bytes(c)
                } else {
                    u16::from_be_bytes(c)
                }
            })
            .collect();
        String::from_utf16(&units).ok()
    };
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return utf16(true, rest);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return utf16(false, rest);
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return Some(s.to_string());
    }
    // Windows-1252 lookalike: only if almost every byte is printable.
    let printable = bytes
        .iter()
        .filter(|b| b.is_ascii_graphic() || b.is_ascii_whitespace() || **b >= 0xA0)
        .count();
    (printable * 100 >= bytes.len() * 97).then(|| bytes.iter().map(|&b| b as char).collect())
}

fn cell(d: &Data) -> String {
    match d {
        Data::Empty | Data::Error(_) => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Data::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        // A spreadsheet date stays a serial number; engine::parse::parse_month reads serials.
        Data::DateTime(dt) => {
            let v = dt.as_f64();
            if v.fract() == 0.0 {
                format!("{}", v as i64)
            } else {
                v.to_string()
            }
        }
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
    }
}

fn trim_grid(mut rows: Vec<Vec<String>>) -> Vec<Vec<String>> {
    for r in &mut rows {
        while r.last().is_some_and(String::is_empty) {
            r.pop();
        }
    }
    while rows.last().is_some_and(Vec::is_empty) {
        rows.pop();
    }
    rows
}

/// Every non-empty sheet of a workbook. Formulas are read as their cached values; nothing is recalculated
/// and no macro runs.
pub fn read_workbook(bytes: &[u8], max_rows: usize) -> Result<Vec<Sheet>, String> {
    let mut wb = open_workbook_auto_from_rs(Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("The workbook could not be opened: {e}."))?;
    let mut out = Vec::new();
    for name in wb.sheet_names() {
        let range = wb
            .worksheet_range(&name)
            .map_err(|e| format!("Sheet {name} could not be read: {e}."))?;
        if range.height() > max_rows {
            return Err(format!(
                "Sheet {name} has {} rows, over the limit of {max_rows}. Refused whole, not truncated.",
                range.height()
            ));
        }
        let rows = trim_grid(range.rows().map(|r| r.iter().map(cell).collect()).collect());
        if !rows.is_empty() {
            out.push(Sheet { name, rows });
        }
    }
    Ok(out)
}

fn unescape_xml(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// The body text of a Word document, paragraph per line, and each of its tables as a sheet.
pub fn read_docx(bytes: &[u8]) -> Result<(String, Vec<Sheet>), String> {
    let mut z = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("Not a readable Word file: {e}."))?;
    let mut xml = String::new();
    z.by_name("word/document.xml")
        .map_err(|_| "The Word file has no document body.".to_string())?
        .read_to_string(&mut xml)
        .map_err(|e| format!("The Word body could not be read: {e}."))?;
    let run = Regex::new(r"<w:t(?:\s[^>]*)?>([^<]*)</w:t>|<w:tab/>|</w:p>").expect("valid");
    let text_of = |frag: &str| {
        let mut out = String::new();
        for m in run.captures_iter(frag) {
            match m.get(1) {
                Some(t) => out.push_str(&unescape_xml(t.as_str())),
                None if m[0].starts_with("<w:tab") => out.push('\t'),
                None => out.push('\n'),
            }
        }
        out
    };
    let mut sheets = Vec::new();
    for (i, tbl) in xml.split("<w:tbl>").skip(1).enumerate() {
        let tbl = tbl.split("</w:tbl>").next().unwrap_or("");
        let rows: Vec<Vec<String>> = tbl
            .split("<w:tr")
            .skip(1)
            .map(|tr| {
                tr.split("<w:tc>")
                    .skip(1)
                    .map(|tc| text_of(tc).trim().replace('\n', " "))
                    .collect()
            })
            .collect();
        let rows = trim_grid(rows);
        if !rows.is_empty() {
            sheets.push(Sheet {
                name: format!("Table {}", i + 1),
                rows,
            });
        }
    }
    Ok((text_of(&xml).trim().to_string(), sheets))
}

/// Read one uploaded file, or every entry of an archive, as far as this crate can.
pub fn read(name: &str, bytes: &[u8], limits: Limits) -> IntakeFile {
    read_depth(name, bytes, limits, 0)
}

fn read_depth(name: &str, bytes: &[u8], limits: Limits, depth: usize) -> IntakeFile {
    let n = bytes.len();
    if n > limits.max_bytes {
        return refused(
            name,
            n,
            format!(
                "The file is {n} bytes, over the limit of {}. Refused whole.",
                limits.max_bytes
            ),
        );
    }
    if n == 0 {
        return refused(name, n, "The file is empty.");
    }
    let kind = sniff(name, bytes);
    let with = |route: Route| file(name, kind, route, n);
    match kind {
        FileKind::Csv | FileKind::Tsv => {
            let text = decode_text(bytes).unwrap_or_default();
            let delim = if kind == FileKind::Tsv { b'\t' } else { b',' };
            let rows = engine::parse::parse_csv(&text, Some(delim));
            if rows.len() > limits.max_rows {
                return refused(name, n, format!("The file has {} rows, over the limit of {}. Refused whole, not truncated.", rows.len(), limits.max_rows));
            }
            IntakeFile {
                sheets: vec![Sheet { name: name.to_string(), rows: trim_grid(rows) }],
                ..with(Route::Rows)
            }
        }
        FileKind::Xlsx | FileKind::Xlsb | FileKind::Ods | FileKind::Xls => match read_workbook(bytes, limits.max_rows) {
            Ok(sheets) => IntakeFile { sheets, ..with(Route::Rows) },
            Err(_) if kind == FileKind::Xls => IntakeFile {
                kind: FileKind::OleDocument,
                note: Some("A legacy Office file that is not a workbook; sent for reading as a document.".into()),
                ..with(Route::Document)
            },
            Err(e) => refused(name, n, e),
        },
        FileKind::Docx => match read_docx(bytes) {
            Ok((text, sheets)) => IntakeFile {
                text: Some(text),
                sheets,
                note: Some("Word body goes to the assist service; its tables are read as sheets.".into()),
                ..with(Route::Document)
            },
            Err(e) => refused(name, n, e),
        },
        FileKind::Text => IntakeFile {
            text: decode_text(bytes),
            ..with(Route::Document)
        },
        FileKind::Pdf | FileKind::Image => with(Route::Document),
        FileKind::AccessDb | FileKind::PhzProject => IntakeFile {
            note: Some(
                "Native ARIES and .phz databases are recognised and kept. Until the native reader ships, \
                 export the project's tables from the program that wrote them as CSV or Excel and drop those too."
                    .into(),
            ),
            ..with(Route::NativeDb)
        },
        FileKind::Zip => {
            if depth > 0 {
                return refused(name, n, "An archive inside an archive is not opened.");
            }
            read_archive(name, bytes, limits)
        }
        FileKind::OleDocument => with(Route::Document),
        FileKind::Unknown => refused(name, n, "The file type is not recognised."),
    }
}

fn read_archive(name: &str, bytes: &[u8], limits: Limits) -> IntakeFile {
    let n = bytes.len();
    let mut z = match zip::ZipArchive::new(Cursor::new(bytes)) {
        Ok(z) => z,
        Err(e) => return refused(name, n, format!("The archive could not be opened: {e}.")),
    };
    if z.len() > limits.max_archive_entries {
        return refused(
            name,
            n,
            format!(
                "The archive has {} entries, over the limit of {}.",
                z.len(),
                limits.max_archive_entries
            ),
        );
    }
    let mut children = Vec::new();
    let mut total = 0usize;
    for i in 0..z.len() {
        let Ok(mut entry) = z.by_index(i) else {
            continue;
        };
        if entry.is_dir() {
            continue;
        }
        let entry_name = entry
            .name()
            .map(|n| n.into_owned())
            .unwrap_or_else(|_| format!("entry {}", i + 1));
        let cap = limits
            .max_bytes
            .min(limits.max_archive_bytes.saturating_sub(total))
            + 1;
        let mut buf = Vec::new();
        if (&mut entry).take(cap as u64).read_to_end(&mut buf).is_err() {
            children.push(refused(&entry_name, 0, "The entry could not be inflated."));
            continue;
        }
        total += buf.len();
        if total > limits.max_archive_bytes {
            return refused(
                name,
                n,
                "The archive inflates past the size limit. Refused whole.",
            );
        }
        children.push(read_depth(&entry_name, &buf, limits, 1));
    }
    IntakeFile {
        children,
        ..file(name, FileKind::Zip, Route::Archive, n)
    }
}

#[derive(Clone, Debug)]
pub struct SheetAnalysis {
    pub sheet: String,
    pub analyzed: Analyzed,
}

/// Run the engine's column detector over every sheet of a file (and of each archive entry).
pub fn analyze(
    f: &IntakeFile,
    limits: ImportLimits,
    remembered: &dyn Fn(&str) -> Option<Remembered>,
) -> Vec<(String, SheetAnalysis)> {
    let mut out = Vec::new();
    for s in &f.sheets {
        out.push((
            f.name.clone(),
            SheetAnalysis {
                sheet: s.name.clone(),
                analyzed: analyze_rows(s.rows.clone(), limits, remembered),
            },
        ));
    }
    for c in &f.children {
        out.extend(analyze(c, limits, remembered));
    }
    out
}

#[cfg(test)]
mod tests;

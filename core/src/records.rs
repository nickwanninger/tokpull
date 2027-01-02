//! Read JSON, JSONC, JSONL, and NDJSON session files as records.

use std::io::{BufRead, BufReader, Cursor};
use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value};

static LONE_SURROGATE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(\\+)u([dD][89abAB][0-9a-fA-F]{2})(\\u[dD][c-fC-F][0-9a-fC-F]{2})?|(\\+)u([dD][c-fC-F][0-9a-fC-F]{2})").unwrap());

/// Python's `json.loads` accepts lone UTF-16 surrogate escapes; serde does not.
/// Replace only unpaired escapes (after an odd run of backslashes) with U+FFFD.
fn replace_lone_surrogates(text: &str) -> String {
    LONE_SURROGATE
        .replace_all(text, |captures: &regex::Captures| {
            let whole = captures[0].to_string();
            let slashes = captures.get(1).or(captures.get(4)).map(|m| m.as_str().len()).unwrap_or(0);
            if slashes % 2 == 0 {
                return whole; // An escaped backslash, not an escape sequence.
            }
            if captures.get(3).is_some() {
                return whole; // A valid high-low pair.
            }
            format!("{}ufffd", "\\".repeat(slashes))
        })
        .into_owned()
}

/// Parse one JSON text with Python's leniency for lone surrogates.
pub fn parse_json(text: &str) -> Option<Value> {
    match serde_json::from_str(text) {
        Ok(value) => Some(value),
        Err(_) if text.contains("\\u") => serde_json::from_str(&replace_lone_surrogates(text)).ok(),
        Err(_) => None,
    }
}

/// One item from a session file: a record, or one unreadable line or file.
pub type Item = Result<Map<String, Value>, ()>;

fn logical_suffix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = raw.strip_suffix(".zst").unwrap_or(&raw);
    Path::new(stripped).extension().and_then(|e| e.to_str()).unwrap_or("").to_string()
}

fn records_from_reader<R: BufRead + 'static>(suffix: String, mut reader: R) -> Box<dyn Iterator<Item = Item>> {
    if suffix == "jsonl" || suffix == "ndjson" {
        let mut buffer = Vec::new();
        let mut done = false;
        return Box::new(std::iter::from_fn(move || loop {
            if done {
                return None;
            }
            buffer.clear();
            match reader.read_until(b'\n', &mut buffer) {
                Ok(0) => return None,
                Ok(_) => {}
                Err(_) => {
                    done = true;
                    return Some(Err(()));
                }
            }
            // Python decodes as it reads: an invalid byte ends the file with one error.
            let Ok(line) = std::str::from_utf8(&buffer) else {
                done = true;
                return Some(Err(()));
            };
            let line = line.strip_suffix('\n').unwrap_or(line);
            let line = line.strip_suffix('\r').unwrap_or(line);
            if line.trim().is_empty() {
                continue;
            }
            match parse_json(line) {
                Some(Value::Object(record)) => return Some(Ok(record)),
                Some(_) => continue,
                None => return Some(Err(())),
            }
        }));
    }
    let mut bytes = Vec::new();
    let data = match reader.read_to_end(&mut bytes).ok().and_then(|_| String::from_utf8(bytes).ok()) {
        None => None,
        Some(text) if suffix == "jsonc" => json5::from_str::<Value>(&text).ok(),
        Some(text) => parse_json(&text),
    };
    match data {
        Some(Value::Array(items)) => Box::new(items.into_iter().filter_map(|item| match item {
            Value::Object(record) => Some(Ok(record)),
            _ => None,
        })),
        Some(Value::Object(record)) => Box::new(std::iter::once(Ok(record))),
        Some(_) => Box::new(std::iter::empty()),
        None => Box::new(std::iter::once(Err(()))),
    }
}

/// Stream the object records of a file from an in-memory uncompressed byte buffer.
pub fn records_from_bytes(logical_path: &Path, bytes: Vec<u8>) -> Box<dyn Iterator<Item = Item>> {
    let suffix = logical_suffix(logical_path);
    records_from_reader(suffix, BufReader::new(Cursor::new(bytes)))
}

/// Stream the object records of a file. Supports raw files and `.zst` compressed files.
pub fn records(path: &Path) -> Box<dyn Iterator<Item = Item>> {
    let is_zst = path.extension().and_then(|e| e.to_str()) == Some("zst");
    if is_zst {
        let Ok(bytes) = crate::archive::zstd_decompress_file(path) else {
            return Box::new(std::iter::once(Err(())));
        };
        return records_from_bytes(path, bytes);
    }
    let suffix = logical_suffix(path);
    let Ok(file) = std::fs::File::open(path) else { return Box::new(std::iter::once(Err(()))) };
    records_from_reader(suffix, BufReader::with_capacity(1 << 16, file))
}

/// Every object record in a file; `on_error` runs once per unreadable item.
pub fn session_records(path: &Path, on_error: &mut dyn FnMut(())) -> Vec<Map<String, Value>> {
    records(path)
        .filter_map(|item| match item {
            Ok(record) => Some(record),
            Err(()) => {
                on_error(());
                None
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surrogates() {
        assert!(parse_json(r#"{"a":"x\ud800y"}"#).is_some());
        assert!(parse_json(r#"{"a":"\\ud800"}"#).is_some());
        assert_eq!(parse_json(r#"{"a":"😀"}"#).unwrap()["a"], "😀");
    }
}

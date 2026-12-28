//! Compare the Rust OpenCode exporter with the Python script on a real database.
//! Set OPENCODE_DB to run it: OPENCODE_DB=~/.local/share/opencode/opencode.db cargo test

#[test]
fn opencode_matches_python() {
    let Ok(path) = std::env::var("OPENCODE_DB") else { return };
    let rust = tokpull_core::export::opencode(std::path::Path::new(&path)).unwrap();
    let output = std::process::Command::new("python3")
        .args(["-c", tokpull_core::export::OPENCODE_SCRIPT, &path])
        .output()
        .unwrap();
    let python: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let python = python.as_array().unwrap();
    assert_eq!(rust.len(), python.len());
    for (left, right) in rust.iter().zip(python) {
        assert_eq!(left, right);
    }
    eprintln!("{} records match", rust.len());
}

//! Model name normalization.

use std::sync::LazyLock;

use regex::Regex;

static DATE_SUFFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"-\d{8}$").unwrap());
static CONTEXT_SUFFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[\d+[km]\]$").unwrap());

/// Replace each hyphen between two digits with a dot (`(?<=\d)-(?=\d)`).
pub fn dot_versions(name: &str) -> String {
    let chars: Vec<char> = name.chars().collect();
    let mut out = String::with_capacity(name.len());
    for (index, &ch) in chars.iter().enumerate() {
        let between = ch == '-'
            && index > 0
            && index + 1 < chars.len()
            && chars[index - 1].is_numeric()
            && chars[index + 1].is_numeric();
        out.push(if between { '.' } else { ch });
    }
    out
}

/// Remove the provider prefix and date suffix; Claude versions use dots.
pub fn normalize_model(name: &str) -> String {
    let lower = name.trim().to_lowercase();
    let name = lower.rsplit('/').next().unwrap_or("");
    let mut name = DATE_SUFFIX.replace(name, "").into_owned();
    if name.starts_with("claude-") {
        name = dot_versions(&name);
        if let Some(stripped) = name.strip_suffix("-thinking") {
            name = stripped.to_string();
        }
    }
    name
}

pub fn pricing_key(name: &str) -> String {
    dot_versions(&normalize_model(name))
}

/// Claude can attach a context size to snapshot model names only.
pub fn coverage_model(model: &str) -> String {
    CONTEXT_SUFFIX.replace(&normalize_model(model), "").into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn examples() {
        assert_eq!(normalize_model("claude-haiku-4-5-20251001"), "claude-haiku-4.5");
        assert_eq!(normalize_model("openai/gpt-5.4"), "gpt-5.4");
        assert_eq!(normalize_model("claude-3-7-sonnet-thinking"), "claude-3.7-sonnet");
        assert_eq!(pricing_key("gpt-4-1"), "gpt-4.1");
        assert_eq!(coverage_model("claude-opus-4-6[1m]"), "claude-opus-4.6");
    }
}

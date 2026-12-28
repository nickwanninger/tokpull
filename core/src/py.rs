//! Python truthiness and conversions on JSON values.

use serde_json::{Map, Value};

pub fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|f| f != 0.0).unwrap_or(true),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
    }
}

/// `value or fallback`.
pub fn or<'a>(value: Option<&'a Value>, fallback: Option<&'a Value>) -> Option<&'a Value> {
    if truthy(value) {
        value
    } else {
        fallback
    }
}

/// Python `str(value)` for JSON values (close enough for identifiers).
pub fn py_str(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => "None".into(),
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                n.to_string()
            } else {
                let f = n.as_f64().unwrap_or(0.0);
                if f.fract() == 0.0 && f.abs() < 1e16 {
                    format!("{f:.1}")
                } else {
                    format!("{f}")
                }
            }
        }
        other => other.to_string(),
    }
}

pub fn as_str(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str)
}

/// A nonnegative JSON integer (Python `type(v) is int and v >= 0`).
pub fn count(value: Option<&Value>) -> Option<i64> {
    let number = value?.as_number()?;
    if let Some(v) = number.as_u64() {
        return Some(v.min(i64::MAX as u64) as i64);
    }
    number.as_i64().filter(|v| *v >= 0)
}

/// A JSON integer of any sign (Python `type(v) is int`).
pub fn int(value: Option<&Value>) -> Option<i64> {
    let number = value?.as_number()?;
    number.as_i64().or_else(|| number.as_u64().map(|v| v.min(i64::MAX as u64) as i64))
}

/// Python `type(v) in (int, float)`.
pub fn number(value: Option<&Value>) -> Option<f64> {
    value?.as_number()?.as_f64()
}

pub fn object(value: Option<&Value>) -> Option<&Map<String, Value>> {
    value.and_then(Value::as_object)
}

static EMPTY: std::sync::LazyLock<Map<String, Value>> = std::sync::LazyLock::new(Map::new);

/// `value if isinstance(value, dict) else {}`.
pub fn object_or_empty(value: Option<&Value>) -> &Map<String, Value> {
    object(value).unwrap_or(&EMPTY)
}

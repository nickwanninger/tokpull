//! Dollar amounts. Python's `Decimal(str(value))` semantics on JSON values.

use std::str::FromStr;

use rust_decimal::Decimal;
use serde_json::Value;

/// Tolerance for cost comparisons: $0.000001.
pub fn epsilon() -> Decimal {
    Decimal::new(1, 6)
}

fn parse(text: &str) -> Option<Decimal> {
    let text = text.trim();
    Decimal::from_str(text).ok().or_else(|| Decimal::from_scientific(text).ok())
}

/// A finite, nonnegative amount, or `None`. Booleans and null give `None`.
pub fn dollars(value: Option<&Value>) -> Option<Decimal> {
    let amount = match value? {
        Value::Number(number) => {
            if let Some(int) = number.as_i64() {
                Decimal::from(int)
            } else if let Some(int) = number.as_u64() {
                Decimal::from(int)
            } else {
                dollars_f64(number.as_f64()?)?
            }
        }
        Value::String(text) => parse(text)?,
        _ => return None,
    };
    (amount >= Decimal::ZERO).then_some(amount)
}

/// `Decimal(str(float))`: the shortest decimal string that round-trips.
pub fn dollars_f64(value: f64) -> Option<Decimal> {
    if !value.is_finite() || value < 0.0 {
        return None;
    }
    // Rust's `{}` prints the shortest round-trip digits, as Python's repr does.
    parse(&format!("{value}")).or_else(|| parse(&format!("{value:e}")))
}

/// `float(Decimal)`: the nearest double.
pub fn to_f64(value: Decimal) -> f64 {
    value.to_string().parse().unwrap_or(0.0)
}

/// Python's `round(float(value), 12)`.
pub fn round12(value: Decimal) -> f64 {
    round_f64(to_f64(value))
}

pub fn round_f64(value: f64) -> f64 {
    if !value.is_finite() {
        return value;
    }
    format!("{value:.12}").parse().unwrap_or(value)
}

/// `Decimal(str(float))` for a float that came from a Decimal (category costs).
pub fn redecimal(value: f64) -> Decimal {
    dollars_f64(value.abs()).map(|d| if value < 0.0 { -d } else { d }).unwrap_or(Decimal::ZERO)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn python_semantics() {
        assert_eq!(dollars(Some(&json!(0.1))), Some(Decimal::from_str("0.1").unwrap()));
        assert_eq!(dollars(Some(&json!(3e-6))), Some(Decimal::from_str("0.000003").unwrap()));
        assert_eq!(dollars(Some(&json!(true))), None);
        assert_eq!(dollars(Some(&json!(-1))), None);
        assert_eq!(dollars(Some(&json!(" 1.5 "))), Some(Decimal::from_str("1.5").unwrap()));
        assert_eq!(dollars(Some(&json!("NaN"))), None);
        assert_eq!(round_f64(0.1 + 0.2), 0.3);
    }
}

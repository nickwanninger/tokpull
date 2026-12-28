//! Timestamps with Python `datetime` semantics.
//!
//! The summary rules used `datetime.fromisoformat`, `fromtimestamp`, and
//! `isoformat`. This module gives the same results for the formats that agent
//! logs use, so dates and session times match the original tool.

use chrono::{DateTime, Datelike, FixedOffset, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Timelike, Utc};
use chrono_tz::Tz;
use serde_json::Value;

/// The zone for calendar-day buckets.
#[derive(Clone, Debug)]
pub struct DisplayZone {
    pub tz: Tz,
    pub name: String,
}

impl DisplayZone {
    pub fn named(name: &str) -> Option<Self> {
        name.parse::<Tz>().ok().map(|tz| Self { tz, name: name.to_string() })
    }

    pub fn system() -> Self {
        iana_time_zone::get_timezone()
            .ok()
            .and_then(|name| Self::named(&name))
            .unwrap_or(Self { tz: Tz::UTC, name: "UTC".into() })
    }

    pub fn date_of(&self, stamp: &DateTime<FixedOffset>) -> String {
        stamp.with_timezone(&self.tz).date_naive().format("%Y-%m-%d").to_string()
    }

    pub fn hour_of(&self, stamp: &DateTime<FixedOffset>) -> u32 {
        stamp.with_timezone(&self.tz).hour()
    }
}

fn digits(text: &str) -> Option<u32> {
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn parse_date(text: &str) -> Option<NaiveDate> {
    let (year, month, day) = match text.len() {
        10 if &text[4..5] == "-" && &text[7..8] == "-" => (&text[0..4], &text[5..7], &text[8..10]),
        8 => (&text[0..4], &text[4..6], &text[6..8]),
        _ => return None,
    };
    NaiveDate::from_ymd_opt(digits(year)? as i32, digits(month)?, digits(day)?)
}

/// `HH[:MM[:SS[.ffffff]]]` or the basic form without colons. Returns microseconds of day.
fn parse_time(text: &str) -> Option<NaiveTime> {
    let (main, fraction) = match text.find(['.', ',']) {
        Some(index) => (&text[..index], Some(&text[index + 1..])),
        None => (text, None),
    };
    let parts: Vec<&str> = if main.contains(':') {
        main.split(':').collect()
    } else {
        main.as_bytes().chunks(2).map(|c| std::str::from_utf8(c).unwrap_or("")).collect()
    };
    if parts.is_empty() || parts.len() > 3 || parts.iter().any(|p| p.len() != 2) {
        return None;
    }
    let hour = digits(parts[0])?;
    let minute = parts.get(1).map(|p| digits(p)).unwrap_or(Some(0))?;
    let second = parts.get(2).map(|p| digits(p)).unwrap_or(Some(0))?;
    let mut micros = 0;
    if let Some(fraction) = fraction {
        if parts.len() != 3 || fraction.is_empty() || !fraction.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        // Python keeps six digits and drops the rest.
        let kept: String = fraction.chars().chain(std::iter::repeat('0')).take(6).collect();
        micros = kept.parse().ok()?;
    }
    NaiveTime::from_hms_micro_opt(hour, minute, second, micros)
}

fn parse_offset(text: &str) -> Option<FixedOffset> {
    let sign = match text.as_bytes().first()? {
        b'+' => 1,
        b'-' => -1,
        _ => return None,
    };
    let time = parse_time(&text[1..])?;
    if time.nanosecond() != 0 {
        return None;
    }
    FixedOffset::east_opt(sign * time.num_seconds_from_midnight() as i32)
}

/// `datetime.fromisoformat(value.replace("Z", "+00:00"))`; `None` for naive values.
pub fn parse_iso(value: &str) -> Option<DateTime<FixedOffset>> {
    let value = value.replace('Z', "+00:00");
    if !value.is_ascii() {
        return None;
    }
    let date_len = if value.len() >= 10 && value.as_bytes()[4] == b'-' { 10 } else { 8 };
    if value.len() < date_len {
        return None;
    }
    let date = parse_date(&value[..date_len])?;
    let rest = &value[date_len..];
    if rest.len() < 2 {
        return None; // A date alone is naive.
    }
    let rest = &rest[1..]; // Python accepts any one separator character.
    let split = rest.find(['+', '-'])?;
    let time = parse_time(&rest[..split])?;
    let offset = parse_offset(&rest[split..])?;
    offset.from_local_datetime(&NaiveDateTime::new(date, time)).single()
}

/// `datetime.fromtimestamp(ms / 1000)` with Python's half-even microsecond rounding.
pub fn from_millis(value: f64) -> Option<DateTime<FixedOffset>> {
    let seconds = value / 1000.0;
    if !seconds.is_finite() {
        return None;
    }
    let whole = seconds.floor();
    let mut micros = ((seconds - whole) * 1e6).round_ties_even() as i64;
    let mut whole = whole as i64;
    if micros >= 1_000_000 {
        whole += 1;
        micros -= 1_000_000;
    }
    let stamp = Utc.timestamp_opt(whole, (micros * 1000) as u32).single()?;
    if !(1..=9999).contains(&stamp.year()) {
        return None;
    }
    Some(stamp.fixed_offset())
}

/// `parse_stamp`: an aware instant from an ISO string or epoch milliseconds.
pub fn parse_stamp(value: Option<&Value>) -> Option<DateTime<FixedOffset>> {
    match value? {
        Value::String(text) => parse_iso(text),
        Value::Number(number) => from_millis(number.as_f64()?),
        _ => None,
    }
}

/// `usage_date`: the calendar day in the display zone.
pub fn usage_date(value: Option<&Value>, zone: &DisplayZone) -> Option<String> {
    parse_stamp(value).map(|stamp| zone.date_of(&stamp))
}

/// `datetime.isoformat()` for a UTC instant: `+00:00` and microseconds when nonzero.
pub fn iso_utc(stamp: &DateTime<FixedOffset>) -> String {
    let utc = stamp.with_timezone(&Utc);
    let micros = utc.nanosecond() / 1000;
    let base = utc.format("%Y-%m-%dT%H:%M:%S").to_string();
    if micros == 0 {
        format!("{base}+00:00")
    } else {
        format!("{base}.{micros:06}+00:00")
    }
}

/// `utc_stamp`: ISO strings only, as a UTC ISO string.
pub fn utc_stamp(value: Option<&Value>) -> Option<String> {
    match value? {
        Value::String(text) => parse_iso(text).map(|stamp| iso_utc(&stamp)),
        _ => None,
    }
}

pub fn now_iso() -> String {
    iso_utc(&Utc::now().fixed_offset())
}

pub fn now_epoch() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn iso_forms() {
        let stamp = parse_iso("2025-10-01T12:34:56.789Z").unwrap();
        assert_eq!(iso_utc(&stamp), "2025-10-01T12:34:56.789000+00:00");
        assert!(parse_iso("2025-10-01T12:34:56").is_none());
        assert_eq!(iso_utc(&parse_iso("2025-10-01 07:00:00-05:00").unwrap()), "2025-10-01T12:00:00+00:00");
        assert_eq!(iso_utc(&parse_iso("2025-10-01T12:34:56.1234567+00:00").unwrap()), "2025-10-01T12:34:56.123456+00:00");
        let zone = DisplayZone::named("America/Chicago").unwrap();
        assert_eq!(usage_date(Some(&json!("2025-10-02T03:00:00Z")), &zone).as_deref(), Some("2025-10-01"));
        assert_eq!(usage_date(Some(&json!(1759374000000i64)), &zone).as_deref(), Some("2025-10-01"));
    }
}

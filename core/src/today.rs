//! Today and the last 7 days, read from `usage.db` for the menu bar popover.
//!
//! Spend is recorded plus estimated cost, the dashboard's "combined" mode.
//! Days are calendar days in the summary time zone, as in `usage_daily`.

use std::path::Path;

use chrono::{Duration, NaiveDate, Utc};
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

/// Days in the window, today included.
pub const DAYS: i64 = 7;

#[derive(Serialize, Debug, Default, Clone, PartialEq)]
pub struct Totals {
    pub spend_usd: f64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cache_read_tokens: i64,
    pub cache_write_tokens: i64,
    pub sessions: i64,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Day {
    /// `YYYY-MM-DD`.
    pub date: String,
    pub totals: Totals,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Harness {
    pub harness: String,
    pub today_usd: f64,
    pub week_usd: f64,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Today {
    /// When the sync wrote the database. The numbers are as new as this.
    pub generated_at: String,
    pub timezone: String,
    pub today: Totals,
    pub week: Totals,
    /// Oldest first; the last day is today. Days without usage have zero totals.
    pub days: Vec<Day>,
    /// Harnesses with spend in the window, by spend in the window, largest first.
    pub harnesses: Vec<Harness>,
}

const TOTALS: &str = "COALESCE(SUM(recorded_cost_usd + priced_estimate_usd), 0), COALESCE(SUM(input_tokens), 0), \
    COALESCE(SUM(output_tokens), 0), COALESCE(SUM(cache_read_tokens), 0), COALESCE(SUM(cache_write_tokens), 0)";

/// Distinct sessions with usage in a date range. A session counts once even if it spans days.
const SESSIONS: &str = "SELECT COUNT(*) FROM (SELECT DISTINCT d.harness, s.session_id FROM usage_daily d \
    JOIN usage_sessions s USING (point_id) WHERE d.date BETWEEN ?1 AND ?2)";

fn totals(db: &Connection, from: &str, to: &str) -> rusqlite::Result<Totals> {
    let mut row = db.query_row(&format!("SELECT {TOTALS} FROM usage_daily WHERE date BETWEEN ?1 AND ?2"), [from, to], |r| {
        Ok(Totals {
            spend_usd: r.get(0)?,
            input_tokens: r.get(1)?,
            output_tokens: r.get(2)?,
            cache_read_tokens: r.get(3)?,
            cache_write_tokens: r.get(4)?,
            sessions: 0,
        })
    })?;
    row.sessions = db.query_row(SESSIONS, [from, to], |r| r.get(0))?;
    Ok(row)
}

/// Read the summary for the day that contains `now` in the summary time zone.
pub fn read(path: &Path, now: chrono::DateTime<Utc>) -> Result<Today, String> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e| e.to_string())?;
    let (generated_at, timezone): (String, String) =
        db.query_row("SELECT generated_at, timezone FROM summary_run", [], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?;
    let zone: chrono_tz::Tz = timezone.parse().map_err(|_| format!("unknown time zone in usage.db: {timezone}"))?;
    let today: NaiveDate = now.with_timezone(&zone).date_naive();
    let first = today - Duration::days(DAYS - 1);
    let (from, to) = (first.format("%Y-%m-%d").to_string(), today.format("%Y-%m-%d").to_string());
    let query = |e: rusqlite::Error| e.to_string();

    let days = (0..DAYS)
        .map(|offset| {
            let date = (first + Duration::days(offset)).format("%Y-%m-%d").to_string();
            totals(&db, &date, &date).map(|totals| Day { date, totals })
        })
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(query)?;

    let mut statement = db
        .prepare(
            "SELECT harness, COALESCE(SUM(CASE WHEN date = ?2 THEN recorded_cost_usd + priced_estimate_usd END), 0) AS today, \
             SUM(recorded_cost_usd + priced_estimate_usd) AS week \
             FROM usage_daily WHERE date BETWEEN ?1 AND ?2 GROUP BY harness HAVING week != 0 ORDER BY week DESC, harness",
        )
        .map_err(query)?;
    let harnesses = statement
        .query_map([&from, &to], |r| Ok(Harness { harness: r.get(0)?, today_usd: r.get(1)?, week_usd: r.get(2)? }))
        .map_err(query)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(query)?;

    Ok(Today {
        generated_at,
        timezone,
        today: days.last().map(|d| d.totals.clone()).unwrap_or_default(),
        week: totals(&db, &from, &to).map_err(query)?,
        days,
        harnesses,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database(dir: &Path) -> std::path::PathBuf {
        let path = dir.join("usage.db");
        let db = Connection::open(&path).unwrap();
        db.execute_batch(include_str!("usage_schema.sql")).unwrap();
        db.execute(
            "INSERT INTO summary_run VALUES (1, 1, '2026-11-27T23:00:00+00:00', 'America/New_York', 0, 0, 0, NULL, 'ok', 0, '{}')",
            [],
        )
        .unwrap();
        // point_id, date, harness, recorded, estimated, input, output, cache read, cache write
        let rows = [
            (1, Some("2026-11-27"), "claude", 1.0, 0.5, 10, 5, 80, 5),
            (2, Some("2026-11-27"), "codex", 0.0, 2.0, 20, 4, 60, 0),
            (3, Some("2026-11-21"), "claude", 3.0, 0.0, 1, 1, 1, 1),
            (4, Some("2026-11-20"), "claude", 100.0, 0.0, 1, 1, 1, 1), // Outside the window.
            (5, None, "pi", 7.0, 0.0, 1, 1, 1, 1),                    // No date.
        ];
        for (id, date, harness, recorded, estimated, i, o, cr, cw) in rows {
            db.execute(
                "INSERT INTO usage_daily VALUES (?1, ?2, 'mac', ?3, 'm', ?4, ?5, ?6, ?7, ?8, ?9, 0, 0, 0, 0)",
                rusqlite::params![id, date, harness, recorded, estimated, i, o, cr, cw],
            )
            .unwrap();
        }
        for (id, session) in [(1, "a"), (2, "b"), (3, "a"), (4, "c")] {
            db.execute("INSERT INTO usage_sessions VALUES (?1, ?2)", rusqlite::params![id, session]).unwrap();
        }
        path
    }

    #[test]
    fn today_and_last_seven_days_in_the_summary_zone() {
        let dir = tempfile::tempdir().unwrap();
        // 03:00 UTC on Nov 28 is still Nov 27 in New York.
        let now = "2026-11-28T03:00:00Z".parse().unwrap();
        let t = read(&database(dir.path()), now).unwrap();
        assert_eq!(t.today, Totals { spend_usd: 3.5, input_tokens: 30, output_tokens: 9, cache_read_tokens: 140, cache_write_tokens: 5, sessions: 2 });
        assert_eq!(t.week.spend_usd, 6.5);
        // Session "a" has usage on two days and counts once.
        assert_eq!(t.week.sessions, 2);
        assert_eq!(t.days.len(), 7);
        assert_eq!((t.days[0].date.as_str(), t.days[0].totals.spend_usd), ("2026-11-21", 3.0));
        assert_eq!(t.days[1].totals, Totals::default());
        assert_eq!(
            t.harnesses,
            [
                Harness { harness: "claude".into(), today_usd: 1.5, week_usd: 4.5 },
                Harness { harness: "codex".into(), today_usd: 2.0, week_usd: 2.0 },
            ]
        );
    }
}

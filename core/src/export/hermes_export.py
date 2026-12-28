"""Export Hermes usage without transcripts or credentials (local or over SSH)."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys


def export(database):
    uri = Path(database).resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=15)) as connection:
        connection.row_factory = sqlite3.Row
        # One read transaction gives a consistent view, including committed WAL data.
        connection.execute("BEGIN")
        tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        fields = ("model", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens",
                  "estimated_cost_usd", "actual_cost_usd", "cost_status", "cost_source")
        sessions = connection.execute("SELECT id, started_at FROM sessions").fetchall()
        records = []
        for session in sessions:
            rows = []
            if "session_model_usage" in tables:
                columns = fields + ("billing_provider", "billing_base_url", "billing_mode", "task", "last_seen")
                available = {row[1] for row in connection.execute("PRAGMA table_info(session_model_usage)")}
                selected = [field for field in columns if field in available]
                rows = [dict(row) for row in connection.execute(
                    f"SELECT {', '.join(selected)} FROM session_model_usage WHERE session_id=?", (session["id"],))]
            if not rows:
                available = {row[1] for row in connection.execute("PRAGMA table_info(sessions)")}
                selected = [field for field in fields if field in available]
                rows = [dict(connection.execute(
                    f"SELECT {', '.join(selected)} FROM sessions WHERE id=?", (session["id"],)).fetchone())]
            for row in rows:
                records.append({"type": "hermes-usage", "session_id": session["id"],
                                "timestamp": (row.pop("last_seen", None) or session["started_at"]) * 1000, **row})
        return records


if __name__ == "__main__":
    json.dump(export(sys.argv[1]), sys.stdout)

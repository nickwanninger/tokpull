"""Export OpenCode usage and tool status from SQLite."""

from contextlib import closing
import json
from pathlib import Path
import re
import sqlite3
import sys


def token_count(data, key):
    count = data.get(key)
    return count if type(count) is int and count > 0 else 0


def usage_record(session_id, message_id, step, timestamp, model, effort, data, version):
    tokens = data.get("tokens") or {}
    cache = tokens.get("cache") or {}
    usage = {"input": token_count(tokens, "input"), "output": token_count(tokens, "output"),
             "cache_read": token_count(cache, "read"), "cache_write": token_count(cache, "write")}
    reasoning = token_count(tokens, "reasoning")
    # Before 1.3.16, OpenCode passed through the provider's output count.
    release = re.match(r"^(\d+)\.(\d+)\.(\d+)", version)
    separate = release is None or tuple(map(int, release.groups())) >= (1, 3, 16)
    total = token_count(tokens, "total")
    subtotal = sum(usage.values())
    if reasoning and total in (subtotal, subtotal + reasoning):
        separate = total == subtotal + reasoning
    if separate:
        usage["output"] += reasoning
    cost = data.get("cost")
    if not any(usage.values()) and not cost:
        return None
    return {"type": "opencode-usage", "session_id": session_id, "message_id": message_id,
            "step": step, "timestamp": timestamp, "model": model, "effort": effort,
            "usage": usage, "estimated_cost_usd": cost}


def tool_record(session_id, message_id, call_id, timestamp, model, name, state):
    return {"type": "opencode-tool", "session_id": session_id, "message_id": message_id, "call_id": call_id,
            "timestamp": timestamp, "model": model, "tool": name, "status": state.get("status")}


def session_records(connection, table):
    """The working folder of each session. Titles and content stay on the source."""
    columns = {row[1] for row in connection.execute(f"PRAGMA table_info({table})")}
    if not {"id", "directory"} <= columns:
        return []
    return [{"type": "opencode-session", "session_id": sid, "directory": directory}
            for sid, directory in connection.execute(f"SELECT id, directory FROM {table}")
            if isinstance(directory, str) and directory]


def export(database):
    uri = Path(database).resolve().as_uri() + "?mode=ro"
    records = []
    with closing(sqlite3.connect(uri, uri=True, timeout=15)) as connection:
        connection.execute("BEGIN")
        tables = {name for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        legacy = {"session", "message", "part"} <= tables
        current = {"session_v2", "session_message"} <= tables
        if not (legacy or current):
            raise ValueError("unrecognized OpenCode database schema")
        if legacy:
            records.extend(session_records(connection, "session"))
            for sid, mid, created, version, data in connection.execute("""
                SELECT m.session_id, m.id, m.time_created, s.version, m.data
                FROM message m JOIN session s ON s.id = m.session_id
                WHERE json_extract(m.data, '$.role') = 'assistant'
            """):
                message = json.loads(data)
                completed = message.get("time", {}).get("completed")
                timestamp = completed or created
                model = message.get("modelID")
                effort = message.get("variant")
                steps = []
                for part_id, added, raw in connection.execute("""
                    SELECT id, time_created, data FROM part WHERE message_id = ?
                    AND json_extract(data, '$.type') IN ('step-finish', 'tool') ORDER BY id
                """, (mid,)):
                    part = json.loads(raw)
                    # Migration can set the row time long after the request.
                    when = added if created <= added <= timestamp else timestamp
                    if part["type"] == "step-finish":
                        steps.append((when, part))
                    else:
                        state = part.get("state") or {}
                        start = (state.get("time") or {}).get("start") or when
                        records.append(tool_record(sid, mid, part.get("callID") or part_id,
                                                   start, model, part.get("tool"), state))
                for step, (when, usage) in enumerate(steps or [(timestamp, message)]):
                    record = usage_record(sid, mid, step, when, model, effort, usage, version)
                    if record:
                        records.append(record)
        if current:
            records.extend(session_records(connection, "session_v2"))
            # The v2 migration preserves v1 message IDs. The v1 parts retain per-step usage.
            unmigrated = "AND NOT EXISTS (SELECT 1 FROM message v1 WHERE v1.id = m.id)" if legacy else ""
            for sid, mid, created, version, data in connection.execute(f"""
                SELECT m.session_id, m.id, m.time_created, s.version, m.data
                FROM session_message m JOIN session_v2 s ON s.id = m.session_id
                WHERE m.type = 'assistant' {unmigrated}
            """):
                message = json.loads(data)
                timestamp = message.get("time", {}).get("completed") or created
                model = message.get("model") or {}
                model_id = model.get("id")
                record = usage_record(sid, mid, 0, timestamp, model_id, model.get("variant"), message, version)
                if record:
                    records.append(record)
                for index, part in enumerate(message.get("content") or []):
                    if part.get("type") == "tool":
                        records.append(tool_record(sid, mid, part.get("id") or f"inline-{index}", created,
                                                   model_id, part.get("name"), part.get("state") or {}))
                if "session_part" in tables:
                    for ordinal, added, raw in connection.execute("""
                        SELECT ordinal, time_created, data FROM session_part
                        WHERE message_id = ? AND type = 'tool'
                    """, (mid,)):
                        part = json.loads(raw)
                        records.append(tool_record(sid, mid, part.get("id") or f"part-{ordinal}", added,
                                                   model_id, part.get("name"), part.get("state") or {}))
    return records


if __name__ == "__main__":
    json.dump(export(sys.argv[1]), sys.stdout)

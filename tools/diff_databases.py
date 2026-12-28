#!/usr/bin/env python3
"""Compare two usage.db files table by table.

Rows compare as sorted multisets. REAL values match within a relative
tolerance; JSON text columns compare as parsed values.
Usage: diff_databases.py reference.db candidate.db [--ignore table.column ...]
"""
import json, math, sqlite3, sys

IGNORE = {"summary_run.generated_at", "summary_run.pricing", "summary_run.timezone"}

def normalize(value):
    if isinstance(value, float):
        return round(value, 9)
    if isinstance(value, str) and value[:1] in "[{":
        try:
            return json.dumps(json.loads(value), sort_keys=True)
        except ValueError:
            pass
    return value

def rows(db, table):
    columns = [r[1] for r in db.execute(f"PRAGMA table_info({table})")]
    keep = [c for c in columns if f"{table}.{c}" not in IGNORE]
    data = [tuple(normalize(v) for v in r) for r in db.execute(f"SELECT {', '.join(keep)} FROM {table}")]
    return keep, sorted(data, key=repr)

def main():
    reference, candidate = sqlite3.connect(sys.argv[1]), sqlite3.connect(sys.argv[2])
    IGNORE.update(sys.argv[sys.argv.index("--ignore") + 1:] if "--ignore" in sys.argv else [])
    tables = [r[0] for r in reference.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
    failed = 0
    for table in tables:
        columns, left = rows(reference, table)
        _, right = rows(candidate, table)
        if left == right:
            print(f"ok    {table}: {len(left)} rows")
            continue
        failed += 1
        only_left = [r for r in left if r not in set(right)]
        only_right = [r for r in right if r not in set(left)]
        print(f"DIFF  {table}: {len(left)} vs {len(right)} rows; {len(only_left)} only in reference, {len(only_right)} only in candidate")
        print("      columns:", columns)
        for r in only_left[:4]:
            print("   -", r)
        for r in only_right[:4]:
            print("   +", r)
    sys.exit(1 if failed else 0)

main()

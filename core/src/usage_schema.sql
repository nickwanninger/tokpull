PRAGMA application_id = 1414482768; -- TOKP
PRAGMA user_version = 2;

CREATE TABLE summary_run (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL,
    generated_at TEXT NOT NULL,
    timezone TEXT NOT NULL,
    files_scanned INTEGER NOT NULL,
    recorded_cost_usd REAL NOT NULL,
    priced_estimate_usd REAL NOT NULL,
    total_cost_usd REAL,
    verification_status TEXT NOT NULL,
    issue_sessions INTEGER NOT NULL,
    pricing TEXT NOT NULL
);

CREATE TABLE sessions (
    harness TEXT NOT NULL,
    id TEXT NOT NULL,
    host TEXT NOT NULL,
    cwd TEXT,
    branch TEXT,
    start TEXT,
    end TEXT,
    first_date TEXT,
    last_date TEXT,
    recorded_cost_usd REAL NOT NULL,
    priced_estimate_usd REAL NOT NULL,
    requests INTEGER NOT NULL,
    tool_calls INTEGER NOT NULL,
    has_recorded_cost INTEGER NOT NULL,
    has_estimated_cost INTEGER NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    unpriced_observations INTEGER NOT NULL,
    verification_observations INTEGER NOT NULL,
    PRIMARY KEY (harness, id)
) WITHOUT ROWID;

CREATE INDEX sessions_host_cwd ON sessions (host, cwd);

CREATE TABLE session_models (
    harness TEXT NOT NULL,
    id TEXT NOT NULL,
    model TEXT NOT NULL,
    PRIMARY KEY (harness, id, model),
    FOREIGN KEY (harness, id) REFERENCES sessions (harness, id)
) WITHOUT ROWID;

CREATE TABLE session_sources (
    harness TEXT NOT NULL,
    id TEXT NOT NULL,
    source TEXT NOT NULL,
    PRIMARY KEY (harness, id, source),
    FOREIGN KEY (harness, id) REFERENCES sessions (harness, id)
) WITHOUT ROWID;

CREATE TABLE session_daily_spend (
    harness TEXT NOT NULL,
    id TEXT NOT NULL,
    date TEXT NOT NULL,
    recorded_cost_usd REAL NOT NULL,
    priced_estimate_usd REAL NOT NULL,
    PRIMARY KEY (harness, id, date),
    FOREIGN KEY (harness, id) REFERENCES sessions (harness, id)
) WITHOUT ROWID;

CREATE TABLE usage_daily (
    point_id INTEGER PRIMARY KEY,
    date TEXT,
    host TEXT NOT NULL,
    harness TEXT NOT NULL,
    model TEXT NOT NULL,
    recorded_cost_usd REAL NOT NULL,
    priced_estimate_usd REAL NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    unpriced_observations INTEGER NOT NULL,
    verification_observations INTEGER NOT NULL,
    snapshot_observations INTEGER NOT NULL,
    inferred_token_cost_usd REAL NOT NULL
);

CREATE INDEX usage_daily_date ON usage_daily (date);

CREATE TABLE usage_sessions (
    point_id INTEGER NOT NULL REFERENCES usage_daily (point_id),
    session_id TEXT NOT NULL,
    PRIMARY KEY (point_id, session_id)
) WITHOUT ROWID;

CREATE TABLE usage_token_costs (
    point_id INTEGER NOT NULL REFERENCES usage_daily (point_id),
    kind TEXT NOT NULL CHECK (kind IN ('recorded', 'estimated')),
    category TEXT NOT NULL CHECK (category IN ('input', 'output', 'cache_read', 'cache_write', 'unallocated')),
    usd REAL NOT NULL,
    PRIMARY KEY (point_id, kind, category)
) WITHOUT ROWID;

CREATE TABLE thinking_daily (
    date TEXT,
    harness TEXT NOT NULL,
    model TEXT NOT NULL,
    host TEXT NOT NULL,
    level TEXT NOT NULL,
    requests INTEGER NOT NULL
);

CREATE TABLE tools_daily (
    date TEXT,
    harness TEXT NOT NULL,
    model TEXT NOT NULL,
    host TEXT NOT NULL,
    tool TEXT NOT NULL,
    calls INTEGER NOT NULL,
    success INTEGER NOT NULL,
    failure INTEGER NOT NULL,
    unknown INTEGER NOT NULL
);

CREATE TABLE activity_hourly (
    date TEXT NOT NULL,
    harness TEXT NOT NULL,
    model TEXT NOT NULL,
    host TEXT NOT NULL,
    hour INTEGER NOT NULL,
    requests INTEGER NOT NULL
);

CREATE TABLE cache_hourly (
    date TEXT NOT NULL,
    hour INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 23),
    host TEXT NOT NULL,
    harness TEXT NOT NULL,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL,
    cache_write_tokens INTEGER NOT NULL,
    PRIMARY KEY (date, hour, host, harness, model)
) WITHOUT ROWID;

CREATE TABLE limit_samples (
    observed_at TEXT NOT NULL,
    harness TEXT NOT NULL,
    limit_id TEXT,
    window_minutes INTEGER NOT NULL,
    used_percent REAL NOT NULL,
    resets_at TEXT
);

CREATE TABLE subscriptions (
    harness TEXT NOT NULL,
    start TEXT,
    end TEXT,
    payer TEXT NOT NULL,
    monthly_usd REAL,
    start_inferred INTEGER,
    outside_dataset INTEGER
);

CREATE TABLE model_summary (
    model TEXT PRIMARY KEY,
    names TEXT NOT NULL,
    unpriced_sessions INTEGER NOT NULL,
    verification_issue_sessions INTEGER NOT NULL,
    sessions INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE parse_errors (
    file TEXT PRIMARY KEY,
    records INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE snapshot_audits (
    session_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    snapshot_file TEXT,
    issues TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE benchmark_run (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    fetched_at REAL,
    intelligence_index_version TEXT,
    warnings TEXT NOT NULL
);

CREATE TABLE benchmark_indices (
    id TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL
);

CREATE TABLE benchmark_models (
    id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    family TEXT NOT NULL,
    family_name TEXT NOT NULL,
    creator TEXT NOT NULL,
    effort TEXT,
    release_date TEXT,
    cost_per_task REAL
);

CREATE TABLE benchmark_scores (
    model_id TEXT NOT NULL REFERENCES benchmark_models (id),
    index_id TEXT NOT NULL REFERENCES benchmark_indices (id),
    score REAL NOT NULL,
    PRIMARY KEY (model_id, index_id)
) WITHOUT ROWID;

CREATE TABLE benchmark_matches (
    model TEXT PRIMARY KEY,
    family TEXT NOT NULL
) WITHOUT ROWID;

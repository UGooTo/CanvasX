-- CanvasX SQLite schema (WAL) · v0.1
-- 权威积分账本在云端；本地 wallet/ledger 仅为离线镜像与展示。
PRAGMA foreign_keys = ON;

-- 身份 / 租户
CREATE TABLE IF NOT EXISTS users (
  sub           TEXT PRIMARY KEY,          -- Casdoor subject
  display_name  TEXT NOT NULL DEFAULT '',
  email         TEXT NOT NULL DEFAULT '',
  avatar        TEXT NOT NULL DEFAULT '',
  vip_level     INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id         TEXT PRIMARY KEY,
  owner_sub  TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 计费（本地镜像）
CREATE TABLE IF NOT EXISTS wallets (
  user_sub        TEXT PRIMARY KEY REFERENCES users(sub) ON DELETE CASCADE,
  balance_credits REAL NOT NULL DEFAULT 0,
  vip_expires_at  TEXT,
  synced_at       TEXT,
  version         INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id              TEXT PRIMARY KEY,
  user_sub        TEXT NOT NULL,
  type            TEXT NOT NULL,           -- grant | consume | refund | sync
  amount          REAL NOT NULL,
  task_id         TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  synced          INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_records (
  id            TEXT PRIMARY KEY,
  task_id       TEXT,
  item_id       TEXT,
  user_sub      TEXT NOT NULL,
  model         TEXT NOT NULL,
  capability    TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  images        INTEGER NOT NULL DEFAULT 0,
  seconds       REAL NOT NULL DEFAULT 0,
  cost_credits  REAL NOT NULL DEFAULT 0,
  raw_usage     TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_records(user_sub, created_at);

-- 模型 / 供应商
CREATE TABLE IF NOT EXISTS provider_profiles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  base_url    TEXT NOT NULL,
  mode        TEXT NOT NULL DEFAULT 'platform',  -- platform | byok
  is_locked   INTEGER NOT NULL DEFAULT 1,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_catalog (
  provider_id     TEXT NOT NULL,
  model_id        TEXT NOT NULL,
  model_type      TEXT NOT NULL DEFAULT '',
  capability      TEXT NOT NULL DEFAULT 'chat',
  endpoint_types  TEXT NOT NULL DEFAULT '[]',
  description     TEXT NOT NULL DEFAULT '',
  cached_at       TEXT NOT NULL,
  PRIMARY KEY (provider_id, model_id)
);
CREATE INDEX IF NOT EXISTS idx_model_cap ON model_catalog(capability);

-- BYOK 凭据：只存钥匙串引用，绝不存明文
CREATE TABLE IF NOT EXISTS api_credentials (
  id           TEXT PRIMARY KEY,
  user_sub     TEXT NOT NULL,
  provider_id  TEXT NOT NULL,
  keyring_ref  TEXT NOT NULL,             -- 系统钥匙串条目名
  created_at   TEXT NOT NULL,
  UNIQUE(user_sub, provider_id)
);

-- 领域：项目 / 素材 / 模板
CREATE TABLE IF NOT EXISTS projects (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  platform     TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS assets (
  id         TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  kind       TEXT NOT NULL DEFAULT 'source',   -- source | result
  path       TEXT NOT NULL,
  meta       TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_templates (
  id        TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  category  TEXT NOT NULL DEFAULT 'ecommerce',
  content   TEXT NOT NULL,
  variables TEXT NOT NULL DEFAULT '[]',
  builtin   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_presets (
  id          TEXT PRIMARY KEY,
  platform    TEXT NOT NULL,
  shot_type   TEXT NOT NULL,
  width       INTEGER NOT NULL,
  height      INTEGER NOT NULL,
  ratio       TEXT NOT NULL DEFAULT '',
  background  TEXT NOT NULL DEFAULT '',
  constraints TEXT NOT NULL DEFAULT '{}',
  UNIQUE(platform, shot_type)
);

-- 任务引擎
CREATE TABLE IF NOT EXISTS batch_jobs (
  id          TEXT PRIMARY KEY,
  user_sub    TEXT NOT NULL,
  project_id  TEXT,
  name        TEXT NOT NULL,
  platform    TEXT NOT NULL DEFAULT '',
  template_id TEXT,
  model       TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft',
  total       INTEGER NOT NULL DEFAULT 0,
  succeeded   INTEGER NOT NULL DEFAULT 0,
  failed      INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id              TEXT PRIMARY KEY,
  batch_id        TEXT REFERENCES batch_jobs(id) ON DELETE CASCADE,
  user_sub        TEXT NOT NULL,
  capability      TEXT NOT NULL,
  model           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'created',
  payload         TEXT NOT NULL DEFAULT '{}',
  result          TEXT NOT NULL DEFAULT '{}',
  error           TEXT NOT NULL DEFAULT '',
  progress        REAL NOT NULL DEFAULT 0,
  retry_count     INTEGER NOT NULL DEFAULT 0,
  max_retries     INTEGER NOT NULL DEFAULT 2,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at      TEXT NOT NULL,
  started_at      TEXT,
  finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, created_at);

CREATE TABLE IF NOT EXISTS task_items (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  idx         INTEGER NOT NULL,
  sku         TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'created',
  payload     TEXT NOT NULL DEFAULT '{}',
  result      TEXT NOT NULL DEFAULT '{}',
  error       TEXT NOT NULL DEFAULT '',
  asset_id    TEXT,
  created_at  TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_items_task ON task_items(task_id, idx);

-- 画布（第二重点，结构先落地）
CREATE TABLE IF NOT EXISTS workflows (
  id         TEXT PRIMARY KEY,
  owner_sub  TEXT NOT NULL,
  name       TEXT NOT NULL,
  graph      TEXT NOT NULL DEFAULT '{}',
  version    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 同步 / 设置 / 审计
CREATE TABLE IF NOT EXISTS outbox (
  id         TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payload    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',
  retry      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         TEXT PRIMARY KEY,
  user_sub   TEXT NOT NULL,
  action     TEXT NOT NULL,
  target     TEXT NOT NULL DEFAULT '',
  detail     TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

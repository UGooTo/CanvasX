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
  category        TEXT NOT NULL DEFAULT '',  -- 新增：模型分类，如"图像"、"对话"、"音视频"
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

-- 插件体系（cx-plugin/v1，见 docs/12-插件与开发中心-落地方案.md）
CREATE TABLE IF NOT EXISTS plugins (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  version       TEXT NOT NULL,
  format        TEXT NOT NULL DEFAULT 'cx-plugin/v1',
  min_app_ver   TEXT NOT NULL DEFAULT '',
  description   TEXT NOT NULL DEFAULT '',
  author        TEXT NOT NULL DEFAULT '',
  license       TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'active',   -- active|disabled|incompatible|missing
  enabled       INTEGER NOT NULL DEFAULT 1,
  error         TEXT NOT NULL DEFAULT '',
  sha256        TEXT NOT NULL DEFAULT '',
  install_path  TEXT NOT NULL DEFAULT '',
  manifest      TEXT NOT NULL DEFAULT '{}',
  installed_at  TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_nodes (
  plugin_id  TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  definition TEXT NOT NULL,
  ord        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (plugin_id, type)
);

CREATE TABLE IF NOT EXISTS plugin_templates (
  plugin_id  TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
  tid        TEXT NOT NULL,
  definition TEXT NOT NULL,
  PRIMARY KEY (plugin_id, tid)
);

CREATE TABLE IF NOT EXISTS plugin_versions (
  id         TEXT PRIMARY KEY,
  plugin_id  TEXT NOT NULL,
  version    TEXT NOT NULL,
  manifest   TEXT NOT NULL,
  nodes      TEXT NOT NULL DEFAULT '[]',
  templates  TEXT NOT NULL DEFAULT '[]',
  sha256     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pv_plugin ON plugin_versions(plugin_id, created_at);

CREATE TABLE IF NOT EXISTS plugin_data (
  plugin_id  TEXT NOT NULL,
  user_sub   TEXT NOT NULL,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (plugin_id, user_sub, key)
);

CREATE TABLE IF NOT EXISTS plugin_audit (
  id         TEXT PRIMARY KEY,
  plugin_id  TEXT NOT NULL DEFAULT '',
  action     TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '{}',
  user_sub   TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- ── AI 对话中心（docs/14，P1 起）────────────────────────────
CREATE TABLE IF NOT EXISTS conversations (
  id          TEXT PRIMARY KEY,               -- c-{ts36}
  user_sub    TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '新对话',
  mode        TEXT NOT NULL DEFAULT 'text',   -- text | image | batch
  expert      TEXT NOT NULL DEFAULT '',
  skills      TEXT NOT NULL DEFAULT '[]',     -- JSON 数组
  context     TEXT NOT NULL DEFAULT '[]',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_sub, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id          TEXT PRIMARY KEY,
  conv_id     TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role        TEXT NOT NULL,                  -- user | assistant
  kind        TEXT NOT NULL DEFAULT 'text',   -- text | image_gen | batch_gen | attach | error
  content     TEXT NOT NULL,
  usage       TEXT,                           -- JSON
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conv_id, created_at);

CREATE TABLE IF NOT EXISTS conversation_attachments (
  id          TEXT PRIMARY KEY,
  conv_id     TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  asset_id    TEXT NOT NULL,
  kind        TEXT NOT NULL,                  -- image | document | folder_item
  summary     TEXT,
  created_at  TEXT NOT NULL
);

-- 生成结果缓存（docs/14 算力最小化 #7）：同 prompt+参考图哈希 7 天内命中直接复用
CREATE TABLE IF NOT EXISTS generation_cache (
  id          TEXT PRIMARY KEY,
  user_sub    TEXT NOT NULL,
  capability  TEXT NOT NULL,                  -- image_sync
  hash        TEXT NOT NULL,                  -- sha256(prompt + 参考图)
  result      TEXT NOT NULL,                  -- JSON：asset_ids / urls / usage
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gencache ON generation_cache(user_sub, capability, hash, created_at);

-- ── 红绿书爆款图文生成器（docs/15，P1 起）──────────────────
CREATE TABLE IF NOT EXISTS redbook_sessions (
  id TEXT PRIMARY KEY,
  user_sub TEXT NOT NULL,
  topic TEXT NOT NULL,
  style_preset TEXT NOT NULL DEFAULT 'fresh',
  page_count INTEGER NOT NULL DEFAULT 5,
  stage TEXT NOT NULL DEFAULT 'planning',       -- planning|outline|generating|result|failed|cancelled
  status TEXT NOT NULL DEFAULT 'running',       -- running|done|failed|cancelled
  outline_json TEXT NOT NULL DEFAULT '{}',
  style_bible_json TEXT NOT NULL DEFAULT '{}',
  content_json TEXT NOT NULL DEFAULT '{}',
  reference_asset_ids_json TEXT NOT NULL DEFAULT '[]',
  prompt_version TEXT NOT NULL DEFAULT 'v1',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rb_sessions_user ON redbook_sessions(user_sub, updated_at DESC);

CREATE TABLE IF NOT EXISTS redbook_pages (
  session_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  type TEXT NOT NULL DEFAULT 'content',          -- cover|content|summary
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  visual TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',        -- pending|generating|qa|ok|failed|skipped
  asset_id TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  qa_json TEXT NOT NULL DEFAULT '{}',
  model TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (session_id, idx),
  FOREIGN KEY (session_id) REFERENCES redbook_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS redbook_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  idx INTEGER NOT NULL DEFAULT -1,
  event TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rb_events_session ON redbook_events(session_id, created_at);

-- 标贴套图工作台（docs/16）：参考图 → 标贴设计稿变体 → 选稿 → 白底图 + 场景套图
CREATE TABLE IF NOT EXISTS label_jobs (
  id TEXT PRIMARY KEY,
  user_sub TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  prompt_extra TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'other',
  categories_json TEXT NOT NULL DEFAULT '[]',
  language TEXT NOT NULL DEFAULT 'en',
  shape TEXT NOT NULL DEFAULT 'round',
  design_count INTEGER NOT NULL DEFAULT 1,
  scene_count INTEGER NOT NULL DEFAULT 5,
  output_size TEXT NOT NULL DEFAULT '800x800',
  motifs_json TEXT NOT NULL DEFAULT '[]',
  scene_prompt TEXT NOT NULL DEFAULT '',
  apply_scene TEXT NOT NULL DEFAULT '',
  fig3_spec TEXT NOT NULL DEFAULT '48 Pcs ；1.8inch 4.5cm',
  fig4_spec TEXT NOT NULL DEFAULT '96 Pcs ；1.8inch 4.5cm',
  scene_guide_json TEXT NOT NULL DEFAULT '{}',
  reference_asset_ids_json TEXT NOT NULL DEFAULT '[]',
  style_summary TEXT NOT NULL DEFAULT '',
  avoid_style_json TEXT NOT NULL DEFAULT '{}',
  stage TEXT NOT NULL DEFAULT 'designing',      -- designing|review|rendering|completed|failed|cancelled
  status TEXT NOT NULL DEFAULT 'running',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_label_jobs_user ON label_jobs(user_sub, updated_at DESC);

CREATE TABLE IF NOT EXISTS label_designs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES label_jobs(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  spec_json TEXT NOT NULL DEFAULT '{}',
  prompt TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',       -- pending|generating|ok|failed
  asset_id TEXT NOT NULL DEFAULT '',
  master_asset_id TEXT NOT NULL DEFAULT '',
  selected INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  qa_json TEXT NOT NULL DEFAULT '{}',
  usage_json TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_label_designs_job ON label_designs(job_id, idx);

CREATE TABLE IF NOT EXISTS label_images (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES label_jobs(id) ON DELETE CASCADE,
  design_id TEXT NOT NULL REFERENCES label_designs(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'scene',           -- white|scene
  scene_key TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',       -- pending|generating|qa|ok|failed
  asset_id TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  qa_json TEXT NOT NULL DEFAULT '{}',
  usage_json TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_label_images_design ON label_images(design_id, idx);

CREATE TABLE IF NOT EXISTS label_events (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  design_id TEXT NOT NULL DEFAULT '',
  idx INTEGER NOT NULL DEFAULT -1,
  event TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_label_events_job ON label_events(job_id, created_at);

-- 省算力标准：参考图风格摘要缓存（同一批参考图跨任务复用视觉理解结果）
CREATE TABLE IF NOT EXISTS label_ref_cache (
  cache_key TEXT PRIMARY KEY,
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);


-- ── 对话批量任务（docs/17）──────────────────────────────────
CREATE TABLE IF NOT EXISTS chat_auto_tasks (
  id              TEXT PRIMARY KEY,
  conv_id         TEXT NOT NULL,
  user_sub        TEXT NOT NULL,
  module_id       TEXT NOT NULL,
  stage           TEXT NOT NULL DEFAULT 'await_file',
  source_asset_id TEXT NOT NULL DEFAULT '',
  source_name     TEXT NOT NULL DEFAULT '',
  topics_json     TEXT NOT NULL DEFAULT '[]',
  draft_json      TEXT NOT NULL DEFAULT '{}',
  run_id          TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cat_conv ON chat_auto_tasks(conv_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cat_stage ON chat_auto_tasks(stage);

CREATE TABLE IF NOT EXISTS chat_batch_runs (
  id               TEXT PRIMARY KEY,
  task_id          TEXT NOT NULL DEFAULT '',
  conv_id          TEXT NOT NULL,
  user_sub         TEXT NOT NULL,
  module_id        TEXT NOT NULL,
  title            TEXT NOT NULL DEFAULT '',
  config_json      TEXT NOT NULL DEFAULT '{}',
  output_root      TEXT NOT NULL DEFAULT '',
  topics_total     INTEGER NOT NULL DEFAULT 0,
  topics_done      INTEGER NOT NULL DEFAULT 0,
  topics_failed    INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'running',
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  started_at       TEXT NOT NULL DEFAULT '',
  finished_at      TEXT NOT NULL DEFAULT '',
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cbr_conv ON chat_batch_runs(conv_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cbr_status ON chat_batch_runs(status);

CREATE TABLE IF NOT EXISTS chat_batch_items (
  id           TEXT PRIMARY KEY,
  run_id       TEXT NOT NULL,
  seq          INTEGER NOT NULL,
  topic        TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  label_job_id TEXT NOT NULL DEFAULT '',
  export_dir   TEXT NOT NULL DEFAULT '',
  images_ok    INTEGER NOT NULL DEFAULT 0,
  error        TEXT NOT NULL DEFAULT '',
  attempts     INTEGER NOT NULL DEFAULT 0,
  started_at   TEXT NOT NULL DEFAULT '',
  finished_at  TEXT NOT NULL DEFAULT '',
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cbi_run ON chat_batch_items(run_id, seq);

CREATE TABLE IF NOT EXISTS chat_batch_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     TEXT NOT NULL,
  event      TEXT NOT NULL,
  data_json  TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cbe_run ON chat_batch_events(run_id, id);

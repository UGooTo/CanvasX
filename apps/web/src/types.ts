export interface AppConfig {
  casdoor: { issuer: string; client_id: string; redirect_uri: string; org: string; pkce: string; token_endpoint_auth_method: string }
  provider: { base_url: string; locked: boolean; unlock_configured: boolean; mode: 'vip' | 'byok' }
  billing: { endpoint_configured: boolean; audience: string }
  platforms: string[]
}

export interface ModelInfo {
  model_id: string
  model_type: string
  capability: string
  endpoints: string[]
  description: string
}

export interface Preset {
  id: string; platform: string; shot_type: string
  width: number; height: number; ratio: string; background: string; constraints: string
}

export interface Template { id: string; name: string; category: string; content: string; variables: string }

export interface Wallet {
  user_sub: string; balance_credits: number; vip_expires_at: string | null
  synced_at: string | null; version: number
  stats: Record<string, number>
}

export interface BatchItem {
  id: string; task_id: string; idx: number; sku: string; status: string
  payload: string; result: string; error: string; asset_id: string | null
  created_at: string; finished_at: string | null
}

export interface BatchDetail {
  batch: { id: string; name: string; platform: string; model: string; status: string; total: number; succeeded: number; failed: number }
  tasks: { id: string; status: string; progress: number; error: string }[]
  items: BatchItem[]
}

export type Page = 'batch' | 'canvas' | 'assets' | 'settings' | 'wallet'

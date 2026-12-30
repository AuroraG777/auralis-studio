export type AudioModule = 'vocal_lab' | 'studio_stems' | 'post_prod' | 'master_broadcast'

export interface AudioJob {
  id: string
  user_id: string
  title: string
  module: AudioModule
  status: 'queued' | 'processing' | 'completed' | 'failed'
  original_path?: string
  parameters?: Record<string, any>
  duration_seconds?: number
  detected_bpm?: number
  detected_key?: string
  error_message?: string
  output_files?: Record<string, string>
  signed_urls?: Record<string, string>
  created_at?: string
}

export interface UserProfile {
  id: string
  role?: string
  credits_minutes?: number
  credits_songs?: number
  total_purchased?: number
  total_used?: number
  is_admin?: boolean
  plan_tier?: string | null
}
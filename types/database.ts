
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "analytics_daily_counts": {
                  Row: {
                    "count": number,"day": string,"event": string,"path": string
                  }
                  Insert: {
                    "count"?: number,"day": string,"event": string,"path": string
                  }
                  Update: {
                    "count"?: number,"day"?: string,"event"?: string,"path"?: string
                  }
                  Relationships: [
                    
                  ]
                },"analytics_events": {
                  Row: {
                    "event": string,"id": string,"occurred_at": string,"properties": NonNullable<Json>,"user_id": string | null
                  }
                  Insert: {
                    "event": string,"id"?: string,"occurred_at"?: string,"properties"?: NonNullable<Json>,"user_id"?: string | null
                  }
                  Update: {
                    "event"?: string,"id"?: string,"occurred_at"?: string,"properties"?: NonNullable<Json>,"user_id"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"billing_rate_limits": {
                  Row: {
                    "action": string,"last_at": string,"locked_until": string | null,"user_id": string
                  }
                  Insert: {
                    "action": string,"last_at"?: string,"locked_until"?: string | null,"user_id": string
                  }
                  Update: {
                    "action"?: string,"last_at"?: string,"locked_until"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"credit_balances": {
                  Row: {
                    "balance": number,"created_at": string,"id": string,"lifetime_credits": number,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "balance"?: number,"created_at"?: string,"id"?: string,"lifetime_credits"?: number,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "balance"?: number,"created_at"?: string,"id"?: string,"lifetime_credits"?: number,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"credit_transactions": {
                  Row: {
                    "amount": number,"balance_after": number,"created_at": string,"description": string | null,"id": string,"metadata": NonNullable<Json>,"reference_id": string,"seq": number,"type": string,"user_id": string
                  }
                  Insert: {
                    "amount": number,"balance_after": number,"created_at"?: string,"description"?: string | null,"id"?: string,"metadata"?: NonNullable<Json>,"reference_id": string,"seq"?: never,"type": string,"user_id": string
                  }
                  Update: {
                    "amount"?: number,"balance_after"?: number,"created_at"?: string,"description"?: string | null,"id"?: string,"metadata"?: NonNullable<Json>,"reference_id"?: string,"seq"?: never,"type"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"drama_analyses": {
                  Row: {
                    "analysis": Json | null,"completed_at": string | null,"created_at": string,"credits_charged": number,"credits_refunded": boolean,"error_code": string | null,"genre": string | null,"id": string,"input_tokens": number | null,"latency_ms": number | null,"model": string | null,"output_tokens": number | null,"project_id": string | null,"prompt_version": string,"provider": string | null,"request_id": string,"schema_version": string,"source_chars": number | null,"source_kind": string,"source_preview": string | null,"source_text": string,"status": string,"title": string,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "analysis"?: Json | null,"completed_at"?: string | null,"created_at"?: string,"credits_charged"?: number,"credits_refunded"?: boolean,"error_code"?: string | null,"genre"?: string | null,"id"?: string,"input_tokens"?: number | null,"latency_ms"?: number | null,"model"?: string | null,"output_tokens"?: number | null,"project_id"?: string | null,"prompt_version": string,"provider"?: string | null,"request_id": string,"schema_version": string,"source_chars"?: never,"source_kind"?: string,"source_preview"?: never,"source_text": string,"status"?: string,"title": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "analysis"?: Json | null,"completed_at"?: string | null,"created_at"?: string,"credits_charged"?: number,"credits_refunded"?: boolean,"error_code"?: string | null,"genre"?: string | null,"id"?: string,"input_tokens"?: number | null,"latency_ms"?: number | null,"model"?: string | null,"output_tokens"?: number | null,"project_id"?: string | null,"prompt_version"?: string,"provider"?: string | null,"request_id"?: string,"schema_version"?: string,"source_chars"?: never,"source_kind"?: string,"source_preview"?: never,"source_text"?: string,"status"?: string,"title"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "drama_analyses_project_owner_fk"
      columns: ["project_id","user_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"episode_versions": {
                  Row: {
                    "base_version_id": string | null,"completed_at": string | null,"content": Json | null,"created_at": string,"credits_charged": number,"credits_refunded": boolean,"direction": string | null,"episode_id": string,"error_code": string | null,"id": string,"input_tokens": number | null,"kind": string,"latency_ms": number | null,"model": string | null,"output_tokens": number | null,"prompt_version": string | null,"provider": string | null,"request_id": string,"schema_version": string,"script_text": string | null,"status": string,"story_version_id": string | null,"target": number | null,"updated_at": string,"user_id": string,"version_number": number | null
                  }
                  Insert: {
                    "base_version_id"?: string | null,"completed_at"?: string | null,"content"?: Json | null,"created_at"?: string,"credits_charged"?: number,"credits_refunded"?: boolean,"direction"?: string | null,"episode_id": string,"error_code"?: string | null,"id"?: string,"input_tokens"?: number | null,"kind": string,"latency_ms"?: number | null,"model"?: string | null,"output_tokens"?: number | null,"prompt_version"?: string | null,"provider"?: string | null,"request_id": string,"schema_version": string,"script_text"?: string | null,"status"?: string,"story_version_id"?: string | null,"target"?: number | null,"updated_at"?: string,"user_id": string,"version_number"?: number | null
                  }
                  Update: {
                    "base_version_id"?: string | null,"completed_at"?: string | null,"content"?: Json | null,"created_at"?: string,"credits_charged"?: number,"credits_refunded"?: boolean,"direction"?: string | null,"episode_id"?: string,"error_code"?: string | null,"id"?: string,"input_tokens"?: number | null,"kind"?: string,"latency_ms"?: number | null,"model"?: string | null,"output_tokens"?: number | null,"prompt_version"?: string | null,"provider"?: string | null,"request_id"?: string,"schema_version"?: string,"script_text"?: string | null,"status"?: string,"story_version_id"?: string | null,"target"?: number | null,"updated_at"?: string,"user_id"?: string,"version_number"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "episode_versions_base_version_id_fkey"
      columns: ["base_version_id"]
isOneToOne: false
      referencedRelation: "episode_versions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "episode_versions_episode_owner_fk"
      columns: ["episode_id","user_id"]
isOneToOne: false
      referencedRelation: "episodes"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "episode_versions_story_version_id_fkey"
      columns: ["story_version_id"]
isOneToOne: false
      referencedRelation: "story_versions"
      referencedColumns: ["id"]
    }
                  ]
                },"episodes": {
                  Row: {
                    "created_at": string,"current_version_id": string | null,"episode_number": number,"id": string,"story_id": string,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "created_at"?: string,"current_version_id"?: string | null,"episode_number": number,"id"?: string,"story_id": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"current_version_id"?: string | null,"episode_number"?: number,"id"?: string,"story_id"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "episodes_current_version_fk"
      columns: ["current_version_id","id"]
isOneToOne: false
      referencedRelation: "episode_versions"
      referencedColumns: ["id","episode_id"]
    },{
      foreignKeyName: "episodes_story_owner_fk"
      columns: ["story_id","user_id"]
isOneToOne: false
      referencedRelation: "stories"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"media_access": {
                  Row: {
                    "granted_at": string,"granted_by": string | null,"user_id": string,"video_tester": boolean
                  }
                  Insert: {
                    "granted_at"?: string,"granted_by"?: string | null,"user_id": string,"video_tester"?: boolean
                  }
                  Update: {
                    "granted_at"?: string,"granted_by"?: string | null,"user_id"?: string,"video_tester"?: boolean
                  }
                  Relationships: [
                    
                  ]
                },"media_assets": {
                  Row: {
                    "bucket": string,"byte_size": number,"character_id": string | null,"created_at": string,"duration_ms": number | null,"has_audio": boolean | null,"height": number,"id": string,"job_id": string | null,"kind": string,"location_id": string | null,"mime": string,"model": string | null,"path": string,"provider": string | null,"sha256": string,"shot_id": string | null,"status": string,"story_id": string,"user_id": string,"video_codec": string | null,"width": number
                  }
                  Insert: {
                    "bucket": string,"byte_size": number,"character_id"?: string | null,"created_at"?: string,"duration_ms"?: number | null,"has_audio"?: boolean | null,"height": number,"id"?: string,"job_id"?: string | null,"kind": string,"location_id"?: string | null,"mime": string,"model"?: string | null,"path": string,"provider"?: string | null,"sha256": string,"shot_id"?: string | null,"status"?: string,"story_id": string,"user_id": string,"video_codec"?: string | null,"width": number
                  }
                  Update: {
                    "bucket"?: string,"byte_size"?: number,"character_id"?: string | null,"created_at"?: string,"duration_ms"?: number | null,"has_audio"?: boolean | null,"height"?: number,"id"?: string,"job_id"?: string | null,"kind"?: string,"location_id"?: string | null,"mime"?: string,"model"?: string | null,"path"?: string,"provider"?: string | null,"sha256"?: string,"shot_id"?: string | null,"status"?: string,"story_id"?: string,"user_id"?: string,"video_codec"?: string | null,"width"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "media_assets_character_fk"
      columns: ["character_id","story_id"]
isOneToOne: false
      referencedRelation: "media_characters"
      referencedColumns: ["id","story_id"]
    },{
      foreignKeyName: "media_assets_job_fk"
      columns: ["job_id"]
isOneToOne: false
      referencedRelation: "media_jobs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "media_assets_job_fk"
      columns: ["job_id"]
isOneToOne: false
      referencedRelation: "ops_media_job_costs"
      referencedColumns: ["job_id"]
    },{
      foreignKeyName: "media_assets_job_fk"
      columns: ["job_id"]
isOneToOne: false
      referencedRelation: "ops_media_stalled"
      referencedColumns: ["job_id"]
    },{
      foreignKeyName: "media_assets_location_fk"
      columns: ["location_id","story_id"]
isOneToOne: false
      referencedRelation: "media_locations"
      referencedColumns: ["id","story_id"]
    },{
      foreignKeyName: "media_assets_shot_fk"
      columns: ["shot_id","story_id"]
isOneToOne: false
      referencedRelation: "media_shots"
      referencedColumns: ["id","story_id"]
    },{
      foreignKeyName: "media_assets_story_owner_fk"
      columns: ["story_id","user_id"]
isOneToOne: false
      referencedRelation: "stories"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"media_characters": {
                  Row: {
                    "appearance": string,"approved_asset_id": string | null,"consistent_traits": string,"created_at": string,"display_name": string,"id": string,"linked_story_version_id": string | null,"name_key": string,"profile_revision": number,"story_id": string,"updated_at": string,"user_id": string,"wardrobe": string
                  }
                  Insert: {
                    "appearance"?: string,"approved_asset_id"?: string | null,"consistent_traits"?: string,"created_at"?: string,"display_name": string,"id"?: string,"linked_story_version_id"?: string | null,"name_key"?: string,"profile_revision"?: number,"story_id": string,"updated_at"?: string,"user_id": string,"wardrobe"?: string
                  }
                  Update: {
                    "appearance"?: string,"approved_asset_id"?: string | null,"consistent_traits"?: string,"created_at"?: string,"display_name"?: string,"id"?: string,"linked_story_version_id"?: string | null,"name_key"?: string,"profile_revision"?: number,"story_id"?: string,"updated_at"?: string,"user_id"?: string,"wardrobe"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "media_characters_approved_asset_fk"
      columns: ["approved_asset_id"]
isOneToOne: false
      referencedRelation: "media_assets"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "media_characters_linked_version_fk"
      columns: ["linked_story_version_id","story_id"]
isOneToOne: false
      referencedRelation: "story_versions"
      referencedColumns: ["id","story_id"]
    },{
      foreignKeyName: "media_characters_story_owner_fk"
      columns: ["story_id","user_id"]
isOneToOne: false
      referencedRelation: "stories"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"media_jobs": {
                  Row: {
                    "actual_usd_micros": number | null,"attempts": number,"character_id": string | null,"completed_at": string | null,"created_at": string,"credits_charged": number,"credits_refunded": boolean,"deadline_at": string | null,"error_code": string | null,"error_retryable": boolean | null,"estimate_usd_micros": number,"id": string,"input": NonNullable<Json>,"kind": string,"lease_expires_at": string | null,"lease_owner": string | null,"location_id": string | null,"model": string,"next_run_at": string | null,"output_asset_id": string | null,"price_version": string,"provider": string,"provider_task_id": string | null,"reconcile_until": string | null,"request_id": string,"shot_id": string | null,"status": string,"submitted_at": string | null,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "actual_usd_micros"?: number | null,"attempts"?: number,"character_id"?: string | null,"completed_at"?: string | null,"created_at"?: string,"credits_charged": number,"credits_refunded"?: boolean,"deadline_at"?: string | null,"error_code"?: string | null,"error_retryable"?: boolean | null,"estimate_usd_micros": number,"id"?: string,"input": NonNullable<Json>,"kind": string,"lease_expires_at"?: string | null,"lease_owner"?: string | null,"location_id"?: string | null,"model": string,"next_run_at"?: string | null,"output_asset_id"?: string | null,"price_version": string,"provider": string,"provider_task_id"?: string | null,"reconcile_until"?: string | null,"request_id": string,"shot_id"?: string | null,"status"?: string,"submitted_at"?: string | null,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "actual_usd_micros"?: number | null,"attempts"?: number,"character_id"?: string | null,"completed_at"?: string | null,"created_at"?: string,"credits_charged"?: number,"credits_refunded"?: boolean,"deadline_at"?: string | null,"error_code"?: string | null,"error_retryable"?: boolean | null,"estimate_usd_micros"?: number,"id"?: string,"input"?: NonNullable<Json>,"kind"?: string,"lease_expires_at"?: string | null,"lease_owner"?: string | null,"location_id"?: string | null,"model"?: string,"next_run_at"?: string | null,"output_asset_id"?: string | null,"price_version"?: string,"provider"?: string,"provider_task_id"?: string | null,"reconcile_until"?: string | null,"request_id"?: string,"shot_id"?: string | null,"status"?: string,"submitted_at"?: string | null,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "media_jobs_character_owner_fk"
      columns: ["character_id","user_id"]
isOneToOne: false
      referencedRelation: "media_characters"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "media_jobs_location_owner_fk"
      columns: ["location_id","user_id"]
isOneToOne: false
      referencedRelation: "media_locations"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "media_jobs_output_asset_fk"
      columns: ["output_asset_id"]
isOneToOne: false
      referencedRelation: "media_assets"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "media_jobs_shot_owner_fk"
      columns: ["shot_id","user_id"]
isOneToOne: false
      referencedRelation: "media_shots"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"media_location_scenes": {
                  Row: {
                    "assigned_by": string,"created_at": string,"episode_id": string,"episode_version_id": string,"location_id": string | null,"run_id": string | null,"scene_number": number,"source_location": string,"source_time_of_day": string,"story_id": string,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "assigned_by": string,"created_at"?: string,"episode_id": string,"episode_version_id": string,"location_id"?: string | null,"run_id"?: string | null,"scene_number": number,"source_location": string,"source_time_of_day": string,"story_id": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "assigned_by"?: string,"created_at"?: string,"episode_id"?: string,"episode_version_id"?: string,"location_id"?: string | null,"run_id"?: string | null,"scene_number"?: number,"source_location"?: string,"source_time_of_day"?: string,"story_id"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "media_location_scenes_episode_owner_fk"
      columns: ["episode_id","user_id"]
isOneToOne: false
      referencedRelation: "episodes"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "media_location_scenes_location_fk"
      columns: ["location_id","story_id"]
isOneToOne: false
      referencedRelation: "media_locations"
      referencedColumns: ["id","story_id"]
    },{
      foreignKeyName: "media_location_scenes_run_id_fkey"
      columns: ["run_id"]
isOneToOne: false
      referencedRelation: "visual_bible_runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "media_location_scenes_story_owner_fk"
      columns: ["story_id","user_id"]
isOneToOne: false
      referencedRelation: "stories"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "media_location_scenes_version_fk"
      columns: ["episode_version_id","episode_id"]
isOneToOne: false
      referencedRelation: "episode_versions"
      referencedColumns: ["id","episode_id"]
    }
                  ]
                },"media_locations": {
                  Row: {
                    "approved_asset_id": string | null,"created_at": string,"day_notes": string,"description": string,"extracted_by_run_id": string | null,"id": string,"name": string,"name_key": string,"night_notes": string,"origin": string,"revision": number,"story_id": string,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "approved_asset_id"?: string | null,"created_at"?: string,"day_notes"?: string,"description"?: string,"extracted_by_run_id"?: string | null,"id"?: string,"name": string,"name_key"?: string,"night_notes"?: string,"origin"?: string,"revision"?: number,"story_id": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "approved_asset_id"?: string | null,"created_at"?: string,"day_notes"?: string,"description"?: string,"extracted_by_run_id"?: string | null,"id"?: string,"name"?: string,"name_key"?: string,"night_notes"?: string,"origin"?: string,"revision"?: number,"story_id"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "media_locations_approved_asset_fk"
      columns: ["approved_asset_id"]
isOneToOne: false
      referencedRelation: "media_assets"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "media_locations_extracted_by_run_id_fkey"
      columns: ["extracted_by_run_id"]
isOneToOne: false
      referencedRelation: "visual_bible_runs"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "media_locations_story_owner_fk"
      columns: ["story_id","user_id"]
isOneToOne: false
      referencedRelation: "stories"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"media_shot_characters": {
                  Row: {
                    "character_id": string,"shot_id": string,"user_id": string
                  }
                  Insert: {
                    "character_id": string,"shot_id": string,"user_id": string
                  }
                  Update: {
                    "character_id"?: string,"shot_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "media_shot_characters_character_fk"
      columns: ["character_id","user_id"]
isOneToOne: false
      referencedRelation: "media_characters"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "media_shot_characters_shot_fk"
      columns: ["shot_id","user_id"]
isOneToOne: false
      referencedRelation: "media_shots"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"media_shots": {
                  Row: {
                    "aspect": string,"audio_mode": string,"created_at": string,"duration_seconds": number,"episode_id": string,"episode_version_id": string,"id": string,"keyframe_asset_id": string | null,"location_id": string | null,"position": number,"prompt": string,"resolution": string,"revision": number,"scene_number": number,"selected_take_asset_id": string | null,"story_id": string,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "aspect"?: string,"audio_mode": string,"created_at"?: string,"duration_seconds": number,"episode_id": string,"episode_version_id": string,"id"?: string,"keyframe_asset_id"?: string | null,"location_id"?: string | null,"position"?: number,"prompt": string,"resolution"?: string,"revision"?: number,"scene_number": number,"selected_take_asset_id"?: string | null,"story_id": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "aspect"?: string,"audio_mode"?: string,"created_at"?: string,"duration_seconds"?: number,"episode_id"?: string,"episode_version_id"?: string,"id"?: string,"keyframe_asset_id"?: string | null,"location_id"?: string | null,"position"?: number,"prompt"?: string,"resolution"?: string,"revision"?: number,"scene_number"?: number,"selected_take_asset_id"?: string | null,"story_id"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "media_shots_episode_owner_fk"
      columns: ["episode_id","user_id"]
isOneToOne: false
      referencedRelation: "episodes"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "media_shots_keyframe_asset_fk"
      columns: ["keyframe_asset_id"]
isOneToOne: false
      referencedRelation: "media_assets"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "media_shots_location_fk"
      columns: ["location_id","story_id"]
isOneToOne: false
      referencedRelation: "media_locations"
      referencedColumns: ["id","story_id"]
    },{
      foreignKeyName: "media_shots_selected_take_asset_fk"
      columns: ["selected_take_asset_id"]
isOneToOne: false
      referencedRelation: "media_assets"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "media_shots_story_owner_fk"
      columns: ["story_id","user_id"]
isOneToOne: false
      referencedRelation: "stories"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "media_shots_version_fk"
      columns: ["episode_version_id","episode_id"]
isOneToOne: false
      referencedRelation: "episode_versions"
      referencedColumns: ["id","episode_id"]
    }
                  ]
                },"media_spend_reservations": {
                  Row: {
                    "actual_micros": number | null,"created_at": string,"day": string,"estimate_micros": number,"job_id": string,"month": string,"released_at": string | null,"user_id": string
                  }
                  Insert: {
                    "actual_micros"?: number | null,"created_at"?: string,"day": string,"estimate_micros": number,"job_id": string,"month": string,"released_at"?: string | null,"user_id": string
                  }
                  Update: {
                    "actual_micros"?: number | null,"created_at"?: string,"day"?: string,"estimate_micros"?: number,"job_id"?: string,"month"?: string,"released_at"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"media_storage_tombstones": {
                  Row: {
                    "attempts": number,"bucket": string,"created_at": string,"id": string,"path": string
                  }
                  Insert: {
                    "attempts"?: number,"bucket": string,"created_at"?: string,"id"?: string,"path": string
                  }
                  Update: {
                    "attempts"?: number,"bucket"?: string,"created_at"?: string,"id"?: string,"path"?: string
                  }
                  Relationships: [
                    
                  ]
                },"profiles": {
                  Row: {
                    "avatar_url": string | null,"created_at": string,"display_name": string | null,"email": string | null,"id": string,"locale": string | null,"updated_at": string
                  }
                  Insert: {
                    "avatar_url"?: string | null,"created_at"?: string,"display_name"?: string | null,"email"?: string | null,"id": string,"locale"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "avatar_url"?: string | null,"created_at"?: string,"display_name"?: string | null,"email"?: string | null,"id"?: string,"locale"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"projects": {
                  Row: {
                    "created_at": string,"description": string | null,"genre": string | null,"id": string,"name": string,"status": string,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "created_at"?: string,"description"?: string | null,"genre"?: string | null,"id"?: string,"name": string,"status"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Update: {
                    "created_at"?: string,"description"?: string | null,"genre"?: string | null,"id"?: string,"name"?: string,"status"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"rate_limit_counters": {
                  Row: {
                    "bucket": string,"count": number,"subject": string,"window_start": string
                  }
                  Insert: {
                    "bucket": string,"count": number,"subject": string,"window_start": string
                  }
                  Update: {
                    "bucket"?: string,"count"?: number,"subject"?: string,"window_start"?: string
                  }
                  Relationships: [
                    
                  ]
                },"stories": {
                  Row: {
                    "created_at": string,"current_version_id": string | null,"episode_count": number,"episode_length_seconds": number,"genre": string | null,"id": string,"platform": string | null,"premise": string,"premise_preview": string | null,"project_id": string | null,"request_id": string,"source_analysis_id": string | null,"target_audience": string | null,"title": string,"tone": string | null,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "created_at"?: string,"current_version_id"?: string | null,"episode_count": number,"episode_length_seconds": number,"genre"?: string | null,"id"?: string,"platform"?: string | null,"premise": string,"premise_preview"?: never,"project_id"?: string | null,"request_id": string,"source_analysis_id"?: string | null,"target_audience"?: string | null,"title": string,"tone"?: string | null,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"current_version_id"?: string | null,"episode_count"?: number,"episode_length_seconds"?: number,"genre"?: string | null,"id"?: string,"platform"?: string | null,"premise"?: string,"premise_preview"?: never,"project_id"?: string | null,"request_id"?: string,"source_analysis_id"?: string | null,"target_audience"?: string | null,"title"?: string,"tone"?: string | null,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "stories_analysis_owner_fk"
      columns: ["source_analysis_id","user_id"]
isOneToOne: false
      referencedRelation: "drama_analyses"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "stories_current_version_fk"
      columns: ["current_version_id","id"]
isOneToOne: false
      referencedRelation: "story_versions"
      referencedColumns: ["id","story_id"]
    },{
      foreignKeyName: "stories_project_owner_fk"
      columns: ["project_id","user_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"story_versions": {
                  Row: {
                    "base_version_id": string | null,"brief": NonNullable<Json>,"completed_at": string | null,"content": Json | null,"created_at": string,"credits_charged": number,"credits_refunded": boolean,"direction": string | null,"error_code": string | null,"id": string,"input_tokens": number | null,"kind": string,"latency_ms": number | null,"model": string | null,"output_tokens": number | null,"prompt_version": string,"provider": string | null,"request_id": string,"schema_version": string,"status": string,"story_id": string,"target": number | null,"updated_at": string,"user_id": string,"version_number": number | null
                  }
                  Insert: {
                    "base_version_id"?: string | null,"brief": NonNullable<Json>,"completed_at"?: string | null,"content"?: Json | null,"created_at"?: string,"credits_charged"?: number,"credits_refunded"?: boolean,"direction"?: string | null,"error_code"?: string | null,"id"?: string,"input_tokens"?: number | null,"kind": string,"latency_ms"?: number | null,"model"?: string | null,"output_tokens"?: number | null,"prompt_version": string,"provider"?: string | null,"request_id": string,"schema_version": string,"status"?: string,"story_id": string,"target"?: number | null,"updated_at"?: string,"user_id": string,"version_number"?: number | null
                  }
                  Update: {
                    "base_version_id"?: string | null,"brief"?: NonNullable<Json>,"completed_at"?: string | null,"content"?: Json | null,"created_at"?: string,"credits_charged"?: number,"credits_refunded"?: boolean,"direction"?: string | null,"error_code"?: string | null,"id"?: string,"input_tokens"?: number | null,"kind"?: string,"latency_ms"?: number | null,"model"?: string | null,"output_tokens"?: number | null,"prompt_version"?: string,"provider"?: string | null,"request_id"?: string,"schema_version"?: string,"status"?: string,"story_id"?: string,"target"?: number | null,"updated_at"?: string,"user_id"?: string,"version_number"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "story_versions_base_version_id_fkey"
      columns: ["base_version_id"]
isOneToOne: false
      referencedRelation: "story_versions"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "story_versions_story_owner_fk"
      columns: ["story_id","user_id"]
isOneToOne: false
      referencedRelation: "stories"
      referencedColumns: ["id","user_id"]
    }
                  ]
                },"stripe_customers": {
                  Row: {
                    "created_at": string,"id": string,"livemode": boolean | null,"stripe_customer_id": string,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "created_at"?: string,"id"?: string,"livemode"?: boolean | null,"stripe_customer_id": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"livemode"?: boolean | null,"stripe_customer_id"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"stripe_webhook_events": {
                  Row: {
                    "attempts": number,"created_at": string,"error_message": string | null,"event_type": string,"id": string,"locked_at": string | null,"processed_at": string | null,"status": string,"stripe_event_id": string,"updated_at": string
                  }
                  Insert: {
                    "attempts"?: number,"created_at"?: string,"error_message"?: string | null,"event_type": string,"id"?: string,"locked_at"?: string | null,"processed_at"?: string | null,"status"?: string,"stripe_event_id": string,"updated_at"?: string
                  }
                  Update: {
                    "attempts"?: number,"created_at"?: string,"error_message"?: string | null,"event_type"?: string,"id"?: string,"locked_at"?: string | null,"processed_at"?: string | null,"status"?: string,"stripe_event_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"subscriptions": {
                  Row: {
                    "cancel_at": string | null,"cancel_at_period_end": boolean,"canceled_at": string | null,"created_at": string,"current_period_end": string | null,"current_period_start": string | null,"ended_at": string | null,"id": string,"livemode": boolean | null,"plan_key": string | null,"scheduled_change_at": string | null,"scheduled_plan_key": string | null,"status": string,"stripe_customer_id": string,"stripe_price_id": string | null,"stripe_subscription_id": string,"stripe_subscription_item_id": string | null,"stripe_synced_at": string,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "cancel_at"?: string | null,"cancel_at_period_end"?: boolean,"canceled_at"?: string | null,"created_at"?: string,"current_period_end"?: string | null,"current_period_start"?: string | null,"ended_at"?: string | null,"id"?: string,"livemode"?: boolean | null,"plan_key"?: string | null,"scheduled_change_at"?: string | null,"scheduled_plan_key"?: string | null,"status": string,"stripe_customer_id": string,"stripe_price_id"?: string | null,"stripe_subscription_id": string,"stripe_subscription_item_id"?: string | null,"stripe_synced_at": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "cancel_at"?: string | null,"cancel_at_period_end"?: boolean,"canceled_at"?: string | null,"created_at"?: string,"current_period_end"?: string | null,"current_period_start"?: string | null,"ended_at"?: string | null,"id"?: string,"livemode"?: boolean | null,"plan_key"?: string | null,"scheduled_change_at"?: string | null,"scheduled_plan_key"?: string | null,"status"?: string,"stripe_customer_id"?: string,"stripe_price_id"?: string | null,"stripe_subscription_id"?: string,"stripe_subscription_item_id"?: string | null,"stripe_synced_at"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"visual_bible_runs": {
                  Row: {
                    "completed_at": string | null,"created_at": string,"credits_charged": number,"credits_refunded": boolean,"direction": string | null,"episode_versions": NonNullable<Json>,"error_code": string | null,"id": string,"input_tokens": number | null,"kind": string,"latency_ms": number | null,"model": string | null,"output_tokens": number | null,"prompt_version": string,"provider": string | null,"request_id": string,"result": Json | null,"schema_version": string,"status": string,"story_id": string,"story_version_id": string,"target_name_key": string | null,"updated_at": string,"user_id": string
                  }
                  Insert: {
                    "completed_at"?: string | null,"created_at"?: string,"credits_charged"?: number,"credits_refunded"?: boolean,"direction"?: string | null,"episode_versions"?: NonNullable<Json>,"error_code"?: string | null,"id"?: string,"input_tokens"?: number | null,"kind": string,"latency_ms"?: number | null,"model"?: string | null,"output_tokens"?: number | null,"prompt_version": string,"provider"?: string | null,"request_id": string,"result"?: Json | null,"schema_version": string,"status"?: string,"story_id": string,"story_version_id": string,"target_name_key"?: string | null,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "completed_at"?: string | null,"created_at"?: string,"credits_charged"?: number,"credits_refunded"?: boolean,"direction"?: string | null,"episode_versions"?: NonNullable<Json>,"error_code"?: string | null,"id"?: string,"input_tokens"?: number | null,"kind"?: string,"latency_ms"?: number | null,"model"?: string | null,"output_tokens"?: number | null,"prompt_version"?: string,"provider"?: string | null,"request_id"?: string,"result"?: Json | null,"schema_version"?: string,"status"?: string,"story_id"?: string,"story_version_id"?: string,"target_name_key"?: string | null,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "visual_bible_runs_story_owner_fk"
      columns: ["story_id","user_id"]
isOneToOne: false
      referencedRelation: "stories"
      referencedColumns: ["id","user_id"]
    },{
      foreignKeyName: "visual_bible_runs_story_version_fk"
      columns: ["story_version_id","story_id"]
isOneToOne: false
      referencedRelation: "story_versions"
      referencedColumns: ["id","story_id"]
    }
                  ]
                }
          }
          Views: {
            "analytics_funnel": {
                  Row: {
                    "day": string | null,"signups": number | null,"visits": number | null,"with_analysis": number | null,"with_checkout_completed": number | null,"with_checkout_started": number | null,"with_episode": number | null,"with_paid_subscription": number | null,"with_project": number | null,"with_story": number | null
                  }
                  Relationships: [
                    
                  ]
                },"ops_ai_failures_daily": {
                  Row: {
                    "credits_charged": number | null,"day": string | null,"error_code": string | null,"failures": number | null,"refunded": number | null,"tool": string | null
                  }
                  Relationships: [
                    
                  ]
                },"ops_media_costs_daily": {
                  Row: {
                    "actual_usd_micros": number | null,"cancelled": number | null,"completed": number | null,"credits_charged": number | null,"credits_refunded": number | null,"day": string | null,"estimate_usd_micros": number | null,"failed": number | null,"jobs": number | null,"kind": string | null,"model": string | null,"provider": string | null
                  }
                  Relationships: [
                    
                  ]
                },"ops_media_job_costs": {
                  Row: {
                    "actual_usd_micros": number | null,"attempts": number | null,"clip_audio": string | null,"clip_seconds": number | null,"completed_at": string | null,"created_at": string | null,"credits_charged": number | null,"credits_refunded": number | null,"error_code": string | null,"estimate_usd_micros": number | null,"job_id": string | null,"kind": string | null,"model": string | null,"price_credits": number | null,"price_version": string | null,"provider": string | null,"provider_task_id": string | null,"reference_images": number | null,"refund_recorded": boolean | null,"spend_actual_micros": number | null,"spend_released": boolean | null,"spend_reserved_micros": number | null,"status": string | null,"submitted_at": string | null,"user_id": string | null
                  }
                  Relationships: [
                    
                  ]
                },"ops_media_stalled": {
                  Row: {
                    "age": string | null,"attempts": number | null,"created_at": string | null,"deadline_at": string | null,"error_code": string | null,"job_id": string | null,"kind": string | null,"lease_expires_at": string | null,"model": string | null,"next_run_at": string | null,"problem": string | null,"provider": string | null,"provider_task_id": string | null,"reconcile_until": string | null,"status": string | null,"submitted_at": string | null,"updated_at": string | null,"user_id": string | null
                  }
                  Insert: {
                           "age"?: never,"attempts"?: number | null,"created_at"?: string | null,"deadline_at"?: string | null,"error_code"?: string | null,"job_id"?: string | null,"kind"?: string | null,"lease_expires_at"?: string | null,"model"?: string | null,"next_run_at"?: string | null,"problem"?: never,"provider"?: string | null,"provider_task_id"?: string | null,"reconcile_until"?: string | null,"status"?: string | null,"submitted_at"?: string | null,"updated_at"?: string | null,"user_id"?: string | null
                         }
                        Update: {
                           "age"?: never,"attempts"?: number | null,"created_at"?: string | null,"deadline_at"?: string | null,"error_code"?: string | null,"job_id"?: string | null,"kind"?: string | null,"lease_expires_at"?: string | null,"model"?: string | null,"next_run_at"?: string | null,"problem"?: never,"provider"?: string | null,"provider_task_id"?: string | null,"reconcile_until"?: string | null,"status"?: string | null,"submitted_at"?: string | null,"updated_at"?: string | null,"user_id"?: string | null
                         }
                        Relationships: [
                    
                  ]
                },"ops_unsettled_runs": {
                  Row: {
                    "age": string | null,"charged_in_ledger": boolean | null,"created_at": string | null,"credit_reference": string | null,"credits_charged": number | null,"error_code": string | null,"kind": string | null,"problem": string | null,"refunded_in_ledger": boolean | null,"run_id": string | null,"status": string | null,"tool": string | null,"updated_at": string | null,"user_id": string | null
                  }
                  Relationships: [
                    
                  ]
                },"ops_webhook_failures": {
                  Row: {
                    "age": string | null,"attempts": number | null,"created_at": string | null,"error_message": string | null,"event_type": string | null,"locked_at": string | null,"problem": string | null,"since_last_attempt": string | null,"status": string | null,"stripe_event_id": string | null,"updated_at": string | null
                  }
                  Insert: {
                           "age"?: never,"attempts"?: number | null,"created_at"?: string | null,"error_message"?: string | null,"event_type"?: string | null,"locked_at"?: string | null,"problem"?: never,"since_last_attempt"?: never,"status"?: string | null,"stripe_event_id"?: string | null,"updated_at"?: string | null
                         }
                        Update: {
                           "age"?: never,"attempts"?: number | null,"created_at"?: string | null,"error_message"?: string | null,"event_type"?: string | null,"locked_at"?: string | null,"problem"?: never,"since_last_attempt"?: never,"status"?: string | null,"stripe_event_id"?: string | null,"updated_at"?: string | null
                         }
                        Relationships: [
                    
                  ]
                }
          }
          Functions: {
            "begin_billing_operation":
{ Args: { "p_action": string,"p_cooldown_seconds": number,"p_lease_seconds"?: number,"p_user_id": string }; Returns: boolean
                           },
"claim_stripe_event":
{ Args: { "p_event_id": string,"p_event_type": string,"p_lease_seconds"?: number }; Returns: string
                           },
"complete_stripe_event":
{ Args: { "p_event_id": string,"p_note"?: string }; Returns: undefined
                           },
"consume_rate_limit":
{ Args: { "p_bucket": string,"p_cost"?: number,"p_limit": number,"p_subject": string,"p_window_seconds": number }; Returns: boolean
                           },
"deduct_credits":
{ Args: { "p_amount": number,"p_description"?: string,"p_metadata"?: Json,"p_reference_id": string,"p_type"?: string,"p_user_id": string }; Returns: {
              "amount": number,"applied": boolean,"balance_after": number,"transaction_id": string
            }[]
                           },
"end_billing_operation":
{ Args: { "p_action": string,"p_user_id": string }; Returns: undefined
                           },
"fail_stripe_event":
{ Args: { "p_error": string,"p_event_id": string }; Returns: undefined
                           },
"grant_credits":
{ Args: { "p_amount": number,"p_description"?: string,"p_metadata"?: Json,"p_reference_id": string,"p_type": string,"p_user_id": string }; Returns: {
              "amount": number,"applied": boolean,"balance_after": number,"transaction_id": string
            }[]
                           },
"increment_analytics_count":
{ Args: { "p_event": string,"p_path": string }; Returns: boolean
                           },
"initialize_user_credits":
{ Args: { "p_amount": number,"p_user_id": string }; Returns: {
              "amount": number,"applied": boolean,"balance_after": number,"transaction_id": string
            }[]
                           },
"media_apply_location_extraction":
{ Args: { "p_input_tokens": number,"p_latency_ms": number,"p_model": string,"p_new_locations": Json,"p_output_tokens": number,"p_run_id": string,"p_scenes": Json,"p_unplaced_scenes": number,"p_user_id": string }; Returns: Json
                           },
"media_claim_jobs":
{ Args: { "p_lease_seconds": number,"p_limit": number,"p_slots": Json,"p_worker": string }; Returns: {
              "actual_usd_micros": number | null,
"attempts": number,
"character_id": string | null,
"completed_at": string | null,
"created_at": string,
"credits_charged": number,
"credits_refunded": boolean,
"deadline_at": string | null,
"error_code": string | null,
"error_retryable": boolean | null,
"estimate_usd_micros": number,
"id": string,
"input": NonNullable<Json>,
"kind": string,
"lease_expires_at": string | null,
"lease_owner": string | null,
"location_id": string | null,
"model": string,
"next_run_at": string | null,
"output_asset_id": string | null,
"price_version": string,
"provider": string,
"provider_task_id": string | null,
"reconcile_until": string | null,
"request_id": string,
"shot_id": string | null,
"status": string,
"submitted_at": string | null,
"updated_at": string,
"user_id": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "media_jobs"
        isOneToOne: false
        isSetofReturn: true
      } },
"media_extend_spend":
{ Args: { "p_global_day_cap": number,"p_global_month_cap": number,"p_job_id": string,"p_total_micros": number,"p_user_day_cap": number,"p_user_id": string,"p_user_month_cap": number }; Returns: boolean
                           },
"media_finalize_spend":
{ Args: { "p_actual_micros": number,"p_job_id": string,"p_release": boolean }; Returns: undefined
                           },
"media_merge_locations":
{ Args: { "p_source_id": string,"p_source_revision": number,"p_target_id": string,"p_user_id": string }; Returns: Json
                           },
"media_reserve_spend":
{ Args: { "p_estimate_micros": number,"p_global_day_cap": number,"p_global_month_cap": number,"p_job_id": string,"p_user_day_cap": number,"p_user_id": string,"p_user_month_cap": number }; Returns: boolean
                           },
"media_retention_sweep":
{ Args: { "p_approved_before": string,"p_limit": number,"p_unapproved_before": string }; Returns: {
              "approved": number,"unapproved": number
            }[]
                           },
"ops_unsettled_users":
{ Args: { "p_after_oldest"?: string,"p_after_user"?: string,"p_limit"?: number,"p_stale_before": string }; Returns: {
              "analyses": number,"episodes": number,"media": number,"oldest_at": string,"stories": number,"user_id": string,"visual_bible": number
            }[]
                           },
"prune_rate_limits":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"rate_limit_used":
{ Args: { "p_bucket": string,"p_subject": string,"p_window_seconds": number }; Returns: number
                           },
"rate_limit_window":
{ Args: { "p_window_seconds": number }; Returns: string
                           },
"refund_credits":
{ Args: { "p_amount"?: number,"p_description"?: string,"p_metadata"?: Json,"p_reference_id": string,"p_user_id": string }; Returns: {
              "amount": number,"applied": boolean,"balance_after": number,"transaction_id": string
            }[]
                           },
"save_stripe_customer":
{ Args: { "p_livemode": boolean,"p_stripe_customer_id": string,"p_user_id": string }; Returns: {
              "outcome": string,"previous_customer_id": string
            }[]
                           },
"set_subscription_livemode":
{ Args: { "p_livemode": boolean,"p_stripe_subscription_id": string }; Returns: undefined
                           },
"stripe_customer_mode_conflict":
{ Args: { "p_livemode": boolean,"p_user_id": string }; Returns: {
              "mapped_customer_id": string,"mapped_livemode": boolean,"reason": string
            }[]
                           },
"upsert_subscription":
{ Args: { "p_cancel_at"?: string,"p_cancel_at_period_end": boolean,"p_canceled_at"?: string,"p_current_period_end"?: string,"p_current_period_start"?: string,"p_ended_at"?: string,"p_plan_key"?: string,"p_scheduled_change_at"?: string,"p_scheduled_plan_key"?: string,"p_status": string,"p_stripe_customer_id": string,"p_stripe_price_id"?: string,"p_stripe_subscription_id": string,"p_stripe_subscription_item_id"?: string,"p_stripe_synced_at": string,"p_user_id": string }; Returns: {
              "plan_key": string,"status": string,"written": boolean
            }[]
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            
          }
        }
} as const

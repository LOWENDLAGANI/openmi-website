import { createClient } from "@supabase/supabase-js";

export const SUPABASE_URL = "https://umjlmqeghfrfpduhkits.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db";

export const BUILDER_CHAT_ENDPOINT = `${SUPABASE_URL}/functions/v1/builder-chat`;
export const BUILDER_PUBLISH_ENDPOINT = `${SUPABASE_URL}/functions/v1/builder-publish`;
export const COMPOSIO_SUPABASE_ENDPOINT = `${SUPABASE_URL}/functions/v1/composio-supabase`;
export const CREDITS_ENDPOINT = `${SUPABASE_URL}/functions/v1/credits`;
export const MODELS_ENDPOINT = `${SUPABASE_URL}/functions/v1/models`;

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

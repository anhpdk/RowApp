// src/lib/supabase.ts
import { createClient, SupabaseClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient | null {
  try {
    if (client) return client;
    if (!url || !key) {
      console.warn(
        "[Supabase] Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Realtime disabled."
      );
      return null;
    }
    client = createClient(url, key, { realtime: { params: { eventsPerSecond: 5 } } });
    return client;
  } catch (err) {
    console.error("[Supabase] init failed:", err);
    return null;
  }
}

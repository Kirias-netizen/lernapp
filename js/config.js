// Öffentliche Supabase-Werte für den Browser. Der Gemini-Schlüssel liegt nur auf dem Server.
export const SUPABASE_URL = "https://pdhdzilewcizrnidstln.supabase.co";
export const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBkaGR6aWxld2NpenJuaWRzdGxuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxNDQxODAsImV4cCI6MjExMTcyMDE4MH0.tRYjGkf-51Lz22G0evTaQPGeBAPT4uv-HNAzaYR-4Gc";

export const GRADE_URL = `${SUPABASE_URL}/functions/v1/lernapp-grade`;
export const GRADE_TIMEOUT_MS = 25000;

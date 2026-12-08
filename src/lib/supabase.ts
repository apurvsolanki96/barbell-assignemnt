import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL ?? '').trim();
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();

const hasValidUrl = /^https?:\/\/.+/.test(supabaseUrl);

export const isSupabaseAuthConfigured = Boolean(hasValidUrl && supabaseAnonKey.length > 0);

// Keep session strictly in JS/React memory (persistSession: false) rather than localStorage
export const supabase: SupabaseClient | null = isSupabaseAuthConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    })
  : null;

export async function requestSupabaseEmailOtp(email: string): Promise<{
  ok: true;
  message: string;
  cooldownSeconds: number;
}> {
  if (!supabase) {
    throw new Error('Supabase Auth is not configured in this environment.');
  }
  const normalized = email.trim().toLowerCase();
  const { error } = await supabase.auth.signInWithOtp({
    email: normalized,
    options: {
      shouldCreateUser: true,
    },
  });

  if (error) {
    const lower = error.message.toLowerCase();
    if (lower.includes('rate limit') || lower.includes('security purposes') || error.status === 429) {
      throw new Error('Please wait 60 seconds before requesting another 6-digit verification code.');
    }
    throw new Error('Unable to send a verification code right now. Please try again shortly.');
  }

  // Generic non-enumerating response: never reveal whether the email already exists
  return {
    ok: true,
    message:
      'If this email address is valid, a 6-digit single-use verification code has been sent to your inbox.',
    cooldownSeconds: 60,
  };
}

export async function verifySupabaseEmailOtp(
  email: string,
  code: string
): Promise<{ accessToken: string }> {
  if (!supabase) {
    throw new Error('Supabase Auth is not configured in this environment.');
  }
  const normalized = email.trim().toLowerCase();
  const token = code.trim();

  const { data, error } = await supabase.auth.verifyOtp({
    email: normalized,
    token,
    type: 'email',
  });

  if (error || !data.session?.access_token) {
    const lower = (error?.message ?? '').toLowerCase();
    if (lower.includes('expired')) {
      throw new Error(
        'This verification code has expired or was already used. Request a new 6-digit code.'
      );
    }
    // Never reveal whether the email address exists in Supabase Auth
    throw new Error(
      'Invalid or expired 6-digit verification code. Double-check the code or request a new one.'
    );
  }

  return { accessToken: data.session.access_token };
}

export async function signOutSupabase(): Promise<void> {
  if (!supabase) return;
  try {
    await supabase.auth.signOut();
  } catch {
    // Ignore network cleanup errors during sign-out
  }
}

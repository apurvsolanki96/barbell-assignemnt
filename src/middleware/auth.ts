import crypto from 'crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { NextFunction, Request, Response } from 'express';
import { upsertProfile } from '../db/repository.ts';

// Ephemeral server signing key (fallback generated in-memory per process if SESSION_SECRET unset)
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const OTP_SECRET = crypto.randomBytes(32).toString('hex');

// Lazy server-side Supabase Auth verifier (reads env vars, never hardcoded)
let cachedSupabaseVerifier: SupabaseClient | null | undefined;
function getSupabaseServerVerifier(): SupabaseClient | null {
  if (cachedSupabaseVerifier !== undefined) {
    return cachedSupabaseVerifier;
  }
  const url = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const anonKey = (process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '').trim();
  if (/^https?:\/\/.+/.test(url) && anonKey.length > 0) {
    cachedSupabaseVerifier = createClient(url, anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    });
  } else {
    cachedSupabaseVerifier = null;
  }
  return cachedSupabaseVerifier;
}

export function isSupabaseServerConfigured(): boolean {
  return getSupabaseServerVerifier() !== null;
}

// PRD Section 10.1 Configurable Prototype Security Policy
export const OTP_POLICY = {
  codeLength: 6,
  expiryMs: 10 * 60 * 1000, // 10 minutes
  resendCooldownMs: 60 * 1000, // 60 seconds
  maxAttempts: 5,
  sessionTtlMs: 24 * 60 * 60 * 1000, // 24 hours
};

interface OtpChallenge {
  email: string;
  salt: string;
  codeHash: string;
  expiresAt: number;
  lastSentAt: number;
  attempts: number;
}

// Ephemeral in-memory OTP challenge store: OTP codes are NEVER logged or stored in PostgreSQL
const otpChallenges = new Map<string, OtpChallenge>();
const revokedSessions = new Map<string, number>();

export interface AuthenticatedUser {
  userId: string;
  email: string;
  authMethod: 'supabase_otp' | 'email_otp' | 'google_firebase';
  sessionId?: string;
}

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
}

function hashOtpCode(code: string, salt: string): string {
  return crypto
    .createHmac('sha256', OTP_SECRET)
    .update(`${salt}:${code}`)
    .digest('hex');
}

function deriveOtpUserId(email: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`plumbline_otp_user:${email.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 24);
  return `otp_${hash}`;
}

export function createOtpChallenge(email: string):
  | { ok: true; code: string; expiresInSeconds: number; cooldownSeconds: number }
  | { ok: false; code: 'COOLDOWN_ACTIVE'; retryAfterSeconds: number } {
  const normalized = email.trim().toLowerCase();
  const now = Date.now();
  const existing = otpChallenges.get(normalized);

  if (existing && now - existing.lastSentAt < OTP_POLICY.resendCooldownMs) {
    const retryAfterSeconds = Math.ceil(
      (OTP_POLICY.resendCooldownMs - (now - existing.lastSentAt)) / 1000
    );
    return { ok: false, code: 'COOLDOWN_ACTIVE', retryAfterSeconds };
  }

  const numericCode = crypto.randomInt(100000, 1000000).toString();
  const salt = crypto.randomBytes(16).toString('hex');
  const codeHash = hashOtpCode(numericCode, salt);

  otpChallenges.set(normalized, {
    email: normalized,
    salt,
    codeHash,
    expiresAt: now + OTP_POLICY.expiryMs,
    lastSentAt: now,
    attempts: 0,
  });

  for (const [key, ch] of otpChallenges.entries()) {
    if (ch.expiresAt < now) {
      otpChallenges.delete(key);
    }
  }

  return {
    ok: true,
    code: numericCode,
    expiresInSeconds: Math.floor(OTP_POLICY.expiryMs / 1000),
    cooldownSeconds: Math.floor(OTP_POLICY.resendCooldownMs / 1000),
  };
}

export function verifyOtpChallenge(
  email: string,
  submittedCode: string
):
  | { ok: true; userId: string; email: string }
  | { ok: false; errorCode: 'OTP_EXPIRED' | 'OTP_INVALID' | 'OTP_LOCKED'; attemptsRemaining: number } {
  const normalized = email.trim().toLowerCase();
  const now = Date.now();
  const challenge = otpChallenges.get(normalized);

  if (!challenge || challenge.expiresAt < now) {
    otpChallenges.delete(normalized);
    return { ok: false, errorCode: 'OTP_EXPIRED', attemptsRemaining: 0 };
  }

  if (challenge.attempts >= OTP_POLICY.maxAttempts) {
    otpChallenges.delete(normalized);
    return { ok: false, errorCode: 'OTP_LOCKED', attemptsRemaining: 0 };
  }

  challenge.attempts += 1;
  const candidateHash = hashOtpCode(submittedCode.trim(), challenge.salt);
  const expectedBuf = Buffer.from(challenge.codeHash, 'hex');
  const candidateBuf = Buffer.from(candidateHash, 'hex');

  const isMatch =
    expectedBuf.length === candidateBuf.length &&
    crypto.timingSafeEqual(expectedBuf, candidateBuf);

  if (!isMatch) {
    const remaining = Math.max(0, OTP_POLICY.maxAttempts - challenge.attempts);
    if (remaining === 0) {
      otpChallenges.delete(normalized);
      return { ok: false, errorCode: 'OTP_LOCKED', attemptsRemaining: 0 };
    }
    return { ok: false, errorCode: 'OTP_INVALID', attemptsRemaining: remaining };
  }

  otpChallenges.delete(normalized);
  return {
    ok: true,
    userId: deriveOtpUserId(normalized),
    email: normalized,
  };
}

interface SessionPayload {
  sub: string;
  email: string;
  jti: string;
  iat: number;
  exp: number;
  method: 'email_otp';
}

export function issueSessionToken(userId: string, email: string): { token: string; expiresAt: number } {
  const now = Date.now();
  const payload: SessionPayload = {
    sub: userId,
    email,
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + OTP_POLICY.sessionTtlMs,
    method: 'email_otp',
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');

  return {
    token: `otp.${encodedPayload}.${signature}`,
    expiresAt: payload.exp,
  };
}

export function verifySessionToken(token: string): SessionPayload | null {
  if (!token.startsWith('otp.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [, encodedPayload, signature] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');

  const sigBuf = Buffer.from(signature);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload.sub || !payload.email || !payload.jti || payload.exp < Date.now()) {
      return null;
    }
    if (revokedSessions.has(payload.jti)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string) {
  const payload = verifySessionToken(token);
  if (payload) {
    revokedSessions.set(payload.jti, payload.exp);
  }
  const now = Date.now();
  for (const [jti, exp] of revokedSessions.entries()) {
    if (exp < now) revokedSessions.delete(jti);
  }
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: 'Authentication required. Sign in with your 6-digit email verification code.',
      code: 'UNAUTHORIZED',
    });
  }

  const token = authHeader.slice('Bearer '.length).trim();

  // Path 1: Prototype server-issued OTP session token (used only when Supabase Auth is not configured)
  if (token.startsWith('otp.')) {
    const session = verifySessionToken(token);
    if (!session) {
      return res.status(401).json({
        error: 'Your session has expired or been signed out. Please request a new verification code.',
        code: 'SESSION_EXPIRED',
      });
    }
    req.authUser = {
      userId: session.sub,
      email: session.email,
      authMethod: 'email_otp',
      sessionId: session.jti,
    };
    return next();
  }

  // Path 2: Authoritative Supabase Auth JWT verification via supabase.auth.getUser(token)
  const supabaseVerifier = getSupabaseServerVerifier();
  if (supabaseVerifier) {
    try {
      const { data, error } = await supabaseVerifier.auth.getUser(token);
      if (error || !data.user?.id || !data.user.email) {
        return res.status(401).json({
          error: 'Invalid or expired Supabase session. Please verify your email again.',
          code: 'INVALID_TOKEN',
        });
      }
      const profile = await upsertProfile(data.user.id, data.user.email, 'supabase_otp');
      req.authUser = {
        userId: profile.userId,
        email: profile.email,
        authMethod: 'supabase_otp',
      };
      return next();
    } catch {
      return res.status(401).json({
        error: 'Unable to verify authentication session.',
        code: 'INVALID_TOKEN',
      });
    }
  }

  return res.status(401).json({
    error: 'Invalid or expired authentication token.',
    code: 'INVALID_TOKEN',
  });
};

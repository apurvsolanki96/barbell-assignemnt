import type { AnalysisReport, PipelineObservations } from '../types/assessment.ts';

export interface UserProfile {
  userId: string;
  email: string;
  authMethod: 'supabase_otp' | 'email_otp' | 'google_firebase';
  createdAt: string;
  lastSignInAt: string;
}

export interface AnalysisSummaryItem {
  analysisId: string;
  filename: string;
  status: string;
  skillId: string;
  skillVersion: string;
  durationS: number | null;
  repsDetected: number;
  meetsCount: number;
  doesNotMeetCount: number;
  cannotAssessCount: number;
  processingTimeMs: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  isSample: boolean;
  createdAt: string;
  completedAt: string | null;
}

export interface FullAnalysisRecord extends AnalysisSummaryItem {
  reportJson: AnalysisReport | null;
  observationsJson: PipelineObservations | null;
}

export interface SkillRevision {
  id: number;
  skillId: string;
  version: string;
  yamlContent: string;
  isActive: boolean;
  createdAt: string;
}

export interface AnalyticsOverview {
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  completionRate: number;
  medianAnalysisMs: number;
  meanPoseConfidence: number;
  meanBarConfidence: number;
  totalFindings: number;
  cannotAssessRate: number;
  cannotAssessBreakdown: Array<{ reason: string; count: number }>;
}

// Keep Bearer token strictly in JavaScript memory (never in localStorage/sessionStorage)
let inMemoryAuthToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthToken(token: string | null) {
  inMemoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken;
}

export function registerUnauthorizedHandler(cb: () => void) {
  onUnauthorizedCallback = cb;
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers ?? {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  const data = await response.json().catch(() => ({}));

  if (response.status === 401 && inMemoryAuthToken && !url.includes('/api/auth/otp/verify')) {
    inMemoryAuthToken = null;
    onUnauthorizedCallback?.();
    throw new Error(data.error || 'Session expired. Please sign in again.');
  }

  if (!response.ok) {
    const err = new Error(data.error || `Request failed (${response.status})`) as Error & {
      status?: number;
      code?: string;
      retryAfterSeconds?: number;
      attemptsRemaining?: number;
    };
    err.status = response.status;
    err.code = data.code || data.errorCode;
    err.retryAfterSeconds = data.retryAfterSeconds;
    err.attemptsRemaining = data.attemptsRemaining;
    throw err;
  }

  return data as T;
}

export const apiClient = {
  requestOtp(email: string, privacyAccepted: boolean) {
    return apiFetch<{
      ok: boolean;
      message: string;
      expiresInSeconds: number;
      cooldownSeconds: number;
      maxAttempts: number;
      deliveryMode: 'email_sent' | 'prototype_preview';
      previewCode?: string;
    }>('/api/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ email, privacyAccepted }),
    });
  },

  verifyOtp(email: string, code: string) {
    return apiFetch<{
      ok: boolean;
      token: string;
      expiresAt: number;
      profile: UserProfile;
    }>('/api/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ email, code }),
    });
  },

  getMe() {
    return apiFetch<{ profile: UserProfile }>('/api/auth/me');
  },

  logout() {
    return apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },

  deleteAccount() {
    return apiFetch<{ ok: boolean; message: string }>('/api/auth/account', {
      method: 'DELETE',
    });
  },

  listAnalyses() {
    return apiFetch<{ analyses: AnalysisSummaryItem[] }>('/api/analyses');
  },

  getAnalysis(analysisId: string) {
    return apiFetch<{ analysis: FullAnalysisRecord }>(`/api/analyses/${encodeURIComponent(analysisId)}`);
  },

  evaluateObservations(payload: {
    observations: PipelineObservations;
    skillJson?: string;
    useGeminiNarrative: boolean;
    isSample?: boolean;
    fileSizeBytes?: number;
    mimeType?: string;
  }) {
    return apiFetch<{
      ok: boolean;
      analysisId: string;
      report: AnalysisReport;
      observations: PipelineObservations;
      retentionExpiresAt: string;
    }>('/api/analyses/evaluate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  reEvaluateAnalysis(analysisId: string, skillJson: string, useGeminiNarrative = false) {
    return apiFetch<{
      ok: boolean;
      analysisId: string;
      previousSkillVersion: string;
      newSkillVersion: string;
      changedFindings: Array<{
        repId: string;
        criterionId: string;
        criterionName: string;
        previousStatus: string;
        newStatus: string;
      }>;
      report: AnalysisReport;
      observations: PipelineObservations;
    }>(`/api/analyses/${encodeURIComponent(analysisId)}/re-evaluate`, {
      method: 'POST',
      body: JSON.stringify({ skillJson, useGeminiNarrative }),
    });
  },

  deleteAnalysis(analysisId: string) {
    return apiFetch<{ ok: boolean }>(`/api/analyses/${encodeURIComponent(analysisId)}`, {
      method: 'DELETE',
    });
  },

  getSkills() {
    return apiFetch<{ defaultJson: string; revisions: SkillRevision[] }>('/api/skills');
  },

  saveSkill(skillJson: string) {
    return apiFetch<{ ok: boolean; revision: SkillRevision }>('/api/skills', {
      method: 'POST',
      body: JSON.stringify({ skillJson }),
    });
  },

  getAnalytics() {
    return apiFetch<AnalyticsOverview>('/api/analytics');
  },
};

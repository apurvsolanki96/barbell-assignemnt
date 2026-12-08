import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import express from 'express';
import { z } from 'zod';
import {
  deleteAccountAndData,
  deleteAnalysisForUser,
  getAllUserReportsForAnalytics,
  getAnalysisForUser,
  getProfileByUserId,
  listAnalysesForUser,
  listSkillVersionsForUser,
  saveAnalysis,
  saveSkillVersionForUser,
  saveVideoAsset,
  upsertProfile,
} from './src/db/repository.ts';
import { groundNarrativeWithGemini } from './src/lib/geminiGrounding.ts';
import { evaluateSquatObservations } from './src/lib/ruleEngine.ts';
import {
  createOtpChallenge,
  isSupabaseServerConfigured,
  issueSessionToken,
  OTP_POLICY,
  requireAuth,
  revokeSessionToken,
  verifyOtpChallenge,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  DEFAULT_SQUAT_SKILL_JSON,
  getDefaultSkill,
  parseAndValidateSkillJson,
} from './src/skills/defaultSquatSkill.ts';
import {
  PipelineObservationsSchema,
  type AnalysisReport,
  type PipelineObservations,
  type SkillDefinition,
} from './src/types/assessment.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const RETENTION_DAYS = 7;

const EmailRequestSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').max(180),
  privacyAccepted: z.literal(true, {
    message: 'You must accept the privacy and video retention notice to continue.',
  }),
});

const OtpVerifySchema = z.object({
  email: z.string().trim().email().max(180),
  code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
});

const EvaluateRequestSchema = z.object({
  observations: PipelineObservationsSchema,
  skillJson: z.string().max(60000).optional(),
  useGeminiNarrative: z.boolean().optional().default(true),
  isSample: z.boolean().optional().default(false),
  fileSizeBytes: z.number().int().nonnegative().optional(),
  mimeType: z.string().max(80).optional(),
});

const ReEvaluateRequestSchema = z.object({
  skillJson: z.string().min(10).max(60000),
  useGeminiNarrative: z.boolean().optional().default(false),
});

const SaveSkillSchema = z.object({
  skillJson: z.string().min(10).max(60000),
});

/**
 * Loads the external squat_assessment_skill.json from disk so edits to the
 * standalone JSON skill file take effect immediately without changing core logic.
 */
function loadExternalSkillFromDisk(): SkillDefinition {
  const skillPath = path.resolve(process.cwd(), 'squat_assessment_skill.json');
  try {
    const raw = fs.readFileSync(skillPath, 'utf8');
    const parsed = parseAndValidateSkillJson(raw);
    if (parsed.ok) {
      return parsed.skill;
    }
    console.warn('External squat_assessment_skill.json validation warning:', parsed.error);
  } catch {
    // Fall back to bundled copy if unavailable
  }
  return getDefaultSkill();
}

async function dispatchOtpEmail(email: string, code: string): Promise<'email_sent' | 'prototype_preview'> {
  const resendKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.OTP_FROM_EMAIL;

  if (resendKey && fromEmail) {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: 'Your AI Squat Analysis Verification Code',
        text: `Your one-time verification code is ${code}. It expires in 10 minutes and can be used once.`,
      }),
    });

    if (!resp.ok) {
      throw new Error('Unable to deliver email verification code via outbound mail provider.');
    }
    return 'email_sent';
  }

  return 'prototype_preview';
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // Health probe (never exposes secrets or credentials)
  app.get('/api/health', (_req, res) => {
    const skill = loadExternalSkillFromDisk();
    res.json({
      ok: true,
      service: 'ai-squat-analysis',
      skillVersion: skill.skill_version,
      supabaseAuthConfigured: isSupabaseServerConfigured(),
    });
  });

  // Serve exact installed MediaPipe WASM binaries locally (prevents CDN version mismatch)
  app.use(
    '/mediapipe-wasm',
    express.static(path.resolve(process.cwd(), 'node_modules/@mediapipe/tasks-vision/wasm'), {
      maxAge: '1d',
    })
  );

  // Cached proxy for MediaPipe Pose Landmarker model
  let cachedPoseModelBuffer: Buffer | null = null;
  app.get('/api/mediapipe/pose_landmarker.task', async (_req, res) => {
    try {
      if (!cachedPoseModelBuffer) {
        const modelUrls = [
          'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
          'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
        ];
        for (const url of modelUrls) {
          const upstream = await fetch(url);
          if (upstream.ok) {
            cachedPoseModelBuffer = Buffer.from(await upstream.arrayBuffer());
            break;
          }
        }
      }
      if (!cachedPoseModelBuffer) {
        return res.status(502).json({ error: 'Unable to fetch pose tracking model.' });
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(cachedPoseModelBuffer);
    } catch (err) {
      console.error('Pose model proxy error:', err);
      return res.status(502).json({ error: 'Unable to load pose tracking model.' });
    }
  });

  // =========================================================================
  // AUTHENTICATION ROUTES (Supabase Auth JWT + Prototype Email OTP Fallback)
  // =========================================================================

  app.post('/api/auth/otp/request', async (req, res) => {
    const parsed = EmailRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid email request.',
        code: 'INVALID_INPUT',
      });
    }

    const { email } = parsed.data;
    const challenge = createOtpChallenge(email);
    if (!challenge.ok) {
      return res.status(429).json({
        error: `Please wait ${challenge.retryAfterSeconds}s before requesting another code.`,
        code: challenge.code,
        retryAfterSeconds: challenge.retryAfterSeconds,
      });
    }

    try {
      const deliveryMode = await dispatchOtpEmail(email, challenge.code);
      // Generic response never reveals whether email already exists
      return res.json({
        ok: true,
        message: 'If this email address is valid, a 6-digit single-use verification code has been issued.',
        expiresInSeconds: challenge.expiresInSeconds,
        cooldownSeconds: challenge.cooldownSeconds,
        maxAttempts: OTP_POLICY.maxAttempts,
        deliveryMode,
        ...(deliveryMode === 'prototype_preview' ? { previewCode: challenge.code } : {}),
      });
    } catch (err) {
      return res.status(503).json({
        error:
          err instanceof Error
            ? err.message
            : 'Temporary email delivery error. Please try again shortly.',
        code: 'DELIVERY_FAILED',
      });
    }
  });

  app.post('/api/auth/otp/verify', async (req, res) => {
    const parsed = OtpVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid verification input.',
        code: 'INVALID_INPUT',
      });
    }

    const { email, code } = parsed.data;
    const verification = verifyOtpChallenge(email, code);
    if (!verification.ok) {
      // Non-enumerating messages: never reveal whether an account exists
      const messages: Record<typeof verification.errorCode, string> = {
        OTP_EXPIRED: 'This verification code is invalid or expired. Request a new 6-digit code.',
        OTP_LOCKED: 'Too many invalid attempts. Request a new 6-digit verification code.',
        OTP_INVALID: `Invalid verification code. ${verification.attemptsRemaining} attempt(s) remaining.`,
      };
      return res.status(401).json({
        error: messages[verification.errorCode],
        code: verification.errorCode,
        attemptsRemaining: verification.attemptsRemaining,
      });
    }

    try {
      const profile = await upsertProfile(verification.userId, verification.email, 'email_otp');
      const session = issueSessionToken(profile.userId, profile.email);
      return res.json({
        ok: true,
        token: session.token,
        expiresAt: session.expiresAt,
        profile: {
          userId: profile.userId,
          email: profile.email,
          authMethod: profile.authMethod,
          createdAt: profile.createdAt,
          lastSignInAt: profile.lastSignInAt,
        },
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to establish session.',
        code: 'SESSION_CREATE_FAILED',
      });
    }
  });

  app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const profile = await getProfileByUserId(req.authUser!.userId);
      if (!profile) {
        return res.status(404).json({ error: 'Profile not found.', code: 'NOT_FOUND' });
      }
      return res.json({
        profile: {
          userId: profile.userId,
          email: profile.email,
          authMethod: profile.authMethod,
          createdAt: profile.createdAt,
          lastSignInAt: profile.lastSignInAt,
        },
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load profile.',
      });
    }
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthRequest, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      revokeSessionToken(authHeader.slice('Bearer '.length).trim());
    }
    return res.json({ ok: true });
  });

  app.delete('/api/auth/account', requireAuth, async (req: AuthRequest, res) => {
    try {
      await deleteAccountAndData(req.authUser!.userId);
      const authHeader = req.headers.authorization;
      if (authHeader?.startsWith('Bearer ')) {
        revokeSessionToken(authHeader.slice('Bearer '.length).trim());
      }
      return res.json({
        ok: true,
        message: 'Account profile, analyses, and video asset records have been deleted.',
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete account.',
      });
    }
  });

  // =========================================================================
  // PROTECTED ASSESSMENT & SKILL ROUTES (Owner derived strictly from token)
  // =========================================================================

  app.get('/api/analyses', requireAuth, async (req: AuthRequest, res) => {
    try {
      const items = await listAnalysesForUser(req.authUser!.userId);
      return res.json({ analyses: items });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list analyses.',
      });
    }
  });

  app.get('/api/analyses/:analysisId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const analysisId = String(req.params.analysisId || '');
      const record = await getAnalysisForUser(req.authUser!.userId, analysisId);
      if (!record) {
        return res.status(404).json({ error: 'Analysis not found.', code: 'NOT_FOUND' });
      }
      return res.json({ analysis: record });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load analysis.',
      });
    }
  });

  app.post('/api/analyses/evaluate', requireAuth, async (req: AuthRequest, res) => {
    const parsed = EvaluateRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Malformed analysis payload.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
    }

    const ownerUserId = req.authUser!.userId;
    const { observations, skillJson, useGeminiNarrative, isSample, fileSizeBytes, mimeType } =
      parsed.data;

    let skill = loadExternalSkillFromDisk();
    if (skillJson) {
      const skillResult = parseAndValidateSkillJson(skillJson);
      if (!skillResult.ok) {
        return res.status(400).json({
          error: skillResult.error,
          code: 'SKILL_CONFIG_ERROR',
        });
      }
      skill = skillResult.skill;
    }

    const analysisId = `an_${crypto.randomBytes(8).toString('hex')}`;
    const deterministic = evaluateSquatObservations(analysisId, observations, skill);

    try {
      if (!deterministic.ok) {
        await saveAnalysis({
          analysisId,
          ownerUserId,
          filename: observations.videoMetadata.filename,
          status: 'failed',
          skillId: skill.skill_id,
          skillVersion: skill.skill_version,
          durationS: observations.videoMetadata.durationS,
          fps: observations.videoMetadata.fps,
          width: observations.videoMetadata.width,
          height: observations.videoMetadata.height,
          repsDetected: 0,
          meetsCount: 0,
          doesNotMeetCount: 0,
          cannotAssessCount: 0,
          processingTimeMs: observations.telemetrySummary.processingTimeMs,
          errorCode: deterministic.errorCode,
          errorMessage: deterministic.errorMessage,
          reportJson: null,
          observationsJson: observations,
          isSample,
          completedAt: new Date(),
        });

        return res.status(422).json({
          ok: false,
          analysisId,
          errorCode: deterministic.errorCode,
          error: deterministic.errorMessage,
        });
      }

      const finalReport = useGeminiNarrative
        ? await groundNarrativeWithGemini(deterministic.report)
        : deterministic.report;

      const saved = await saveAnalysis({
        analysisId,
        ownerUserId,
        filename: observations.videoMetadata.filename,
        status: 'completed',
        skillId: finalReport.skill_id,
        skillVersion: finalReport.skill_version,
        durationS: observations.videoMetadata.durationS,
        fps: observations.videoMetadata.fps,
        width: observations.videoMetadata.width,
        height: observations.videoMetadata.height,
        repsDetected: finalReport.summary.reps_detected,
        meetsCount: finalReport.summary.meets,
        doesNotMeetCount: finalReport.summary.does_not_meet,
        cannotAssessCount: finalReport.summary.cannot_assess,
        processingTimeMs: observations.telemetrySummary.processingTimeMs,
        reportJson: finalReport,
        observationsJson: observations,
        isSample,
        completedAt: new Date(),
      });

      const retentionExpiresAt = new Date(Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000);
      await saveVideoAsset({
        assetId: `va_${crypto.randomBytes(6).toString('hex')}`,
        analysisId,
        ownerUserId,
        storagePath: `private/${ownerUserId}/${analysisId}/${path.basename(observations.videoMetadata.filename)}`,
        assetType: isSample ? 'evaluation_sample' : 'client_local_source_video',
        mimeType: mimeType ?? 'video/mp4',
        sizeBytes: fileSizeBytes ?? 0,
        retentionExpiresAt,
      });

      return res.json({
        ok: true,
        analysisId: saved.analysisId,
        report: finalReport,
        observations,
        retentionExpiresAt,
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to store analysis results.',
      });
    }
  });

  app.post('/api/analyses/:analysisId/re-evaluate', requireAuth, async (req: AuthRequest, res) => {
    const parsed = ReEvaluateRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid skill JSON payload.' });
    }

    const skillCheck = parseAndValidateSkillJson(parsed.data.skillJson);
    if (!skillCheck.ok) {
      return res.status(400).json({ error: skillCheck.error, code: 'SKILL_CONFIG_ERROR' });
    }

    try {
      const ownerUserId = req.authUser!.userId;
      const sourceAnalysisId = String(req.params.analysisId || '');
      const existing = await getAnalysisForUser(ownerUserId, sourceAnalysisId);
      if (!existing || !existing.observationsJson) {
        return res.status(404).json({
          error: 'Stored analysis observations not found for re-evaluation.',
        });
      }

      const observations = existing.observationsJson as PipelineObservations;
      const newAnalysisId = `an_${crypto.randomBytes(8).toString('hex')}`;
      const evaluated = evaluateSquatObservations(newAnalysisId, observations, skillCheck.skill);

      if (!evaluated.ok) {
        return res.status(422).json({
          ok: false,
          errorCode: evaluated.errorCode,
          error: evaluated.errorMessage,
        });
      }

      const finalReport = parsed.data.useGeminiNarrative
        ? await groundNarrativeWithGemini(evaluated.report)
        : evaluated.report;

      await saveAnalysis({
        analysisId: newAnalysisId,
        ownerUserId,
        filename: existing.filename,
        status: 'completed',
        skillId: finalReport.skill_id,
        skillVersion: finalReport.skill_version,
        durationS: existing.durationS,
        fps: existing.fps,
        width: existing.width,
        height: existing.height,
        repsDetected: finalReport.summary.reps_detected,
        meetsCount: finalReport.summary.meets,
        doesNotMeetCount: finalReport.summary.does_not_meet,
        cannotAssessCount: finalReport.summary.cannot_assess,
        processingTimeMs: 42,
        reportJson: finalReport,
        observationsJson: observations,
        isSample: existing.isSample,
        completedAt: new Date(),
      });

      const previousReport = existing.reportJson as AnalysisReport | null;
      const diffs: Array<{
        repId: string;
        criterionId: string;
        criterionName: string;
        previousStatus: string;
        newStatus: string;
      }> = [];

      if (previousReport) {
        const prevMap = new Map<string, string>();
        for (const r of previousReport.repetitions) {
          for (const f of r.findings) {
            prevMap.set(`${r.rep_id}::${f.criterion_id}`, f.status);
          }
        }
        for (const r of finalReport.repetitions) {
          for (const f of r.findings) {
            const prev = prevMap.get(`${r.rep_id}::${f.criterion_id}`) ?? 'NOT_PRESENT';
            if (prev !== f.status) {
              diffs.push({
                repId: r.rep_id,
                criterionId: f.criterion_id,
                criterionName: f.criterion_name,
                previousStatus: prev,
                newStatus: f.status,
              });
            }
          }
        }
      }

      return res.json({
        ok: true,
        analysisId: newAnalysisId,
        previousSkillVersion: existing.skillVersion,
        newSkillVersion: finalReport.skill_version,
        changedFindings: diffs,
        report: finalReport,
        observations,
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to re-evaluate analysis.',
      });
    }
  });

  app.delete('/api/analyses/:analysisId', requireAuth, async (req: AuthRequest, res) => {
    try {
      const analysisId = String(req.params.analysisId || '');
      const result = await deleteAnalysisForUser(req.authUser!.userId, analysisId);
      if (!result.deleted) {
        return res.status(404).json({ error: 'Analysis not found.' });
      }
      return res.json({ ok: true });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete analysis.',
      });
    }
  });

  app.get('/api/skills', requireAuth, async (req: AuthRequest, res) => {
    try {
      const revisions = await listSkillVersionsForUser(req.authUser!.userId);
      const diskSkill = loadExternalSkillFromDisk();
      return res.json({
        defaultJson: JSON.stringify(diskSkill, null, 2) || DEFAULT_SQUAT_SKILL_JSON,
        revisions,
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load skill versions.',
      });
    }
  });

  app.post('/api/skills', requireAuth, async (req: AuthRequest, res) => {
    const parsed = SaveSkillSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid skill JSON payload.' });
    }

    const validated = parseAndValidateSkillJson(parsed.data.skillJson);
    if (!validated.ok) {
      return res.status(400).json({ error: validated.error, code: 'SKILL_INVALID' });
    }

    try {
      const saved = await saveSkillVersionForUser({
        ownerUserId: req.authUser!.userId,
        skillId: validated.skill.skill_id,
        version: validated.skill.skill_version,
        yamlContent: parsed.data.skillJson,
      });
      return res.json({ ok: true, revision: saved, parsedSkill: validated.skill });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save skill revision.',
      });
    }
  });

  app.get('/api/analytics', requireAuth, async (req: AuthRequest, res) => {
    try {
      const records = await getAllUserReportsForAnalytics(req.authUser!.userId);
      const total = records.length;
      const completed = records.filter((r) => r.status === 'completed');
      const failed = records.filter((r) => r.status === 'failed');

      const times = completed
        .map((r) => r.processingTimeMs ?? 0)
        .filter((t) => t > 0)
        .sort((a, b) => a - b);
      const medianMs = times.length > 0 ? times[Math.floor(times.length / 2)] : 0;

      let totalFindings = 0;
      let totalCannotAssess = 0;
      const cannotAssessReasons = new Map<string, number>();
      const poseConfs: number[] = [];
      const barConfs: number[] = [];

      for (const row of completed) {
        totalFindings += row.meetsCount + row.doesNotMeetCount + row.cannotAssessCount;
        totalCannotAssess += row.cannotAssessCount;

        const obs = row.observationsJson as PipelineObservations | null;
        if (obs?.telemetrySummary) {
          poseConfs.push(obs.telemetrySummary.meanPoseConfidence);
          barConfs.push(obs.telemetrySummary.meanBarConfidence);
        }

        const report = row.reportJson as AnalysisReport | null;
        if (report) {
          for (const rep of report.repetitions) {
            for (const f of rep.findings) {
              if (f.status === 'Cannot assess') {
                const reason =
                  f.criterion_id === 'stance_width_and_toe_angle' ||
                  f.criterion_id === 'knees_parallel_to_feet'
                    ? 'Side-view geometry limitation (frontal view required)'
                    : f.criterion_id === 'eye_gaze'
                      ? 'Unverified face/eye resolution'
                      : f.uncertainty_reason ?? 'Low landmark or bar confidence';
                cannotAssessReasons.set(reason, (cannotAssessReasons.get(reason) ?? 0) + 1);
              }
            }
          }
        }
      }

      const avg = (arr: number[]) =>
        arr.length > 0 ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2)) : 0;

      return res.json({
        totalRuns: total,
        completedRuns: completed.length,
        failedRuns: failed.length,
        completionRate: total > 0 ? Number(((completed.length / total) * 100).toFixed(1)) : 0,
        medianAnalysisMs: medianMs,
        meanPoseConfidence: avg(poseConfs),
        meanBarConfidence: avg(barConfs),
        totalFindings,
        cannotAssessRate:
          totalFindings > 0 ? Number(((totalCannotAssess / totalFindings) * 100).toFixed(1)) : 0,
        cannotAssessBreakdown: Array.from(cannotAssessReasons.entries())
          .map(([reason, count]) => ({ reason, count }))
          .sort((a, b) => b.count - a.count),
      });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load analytics.',
      });
    }
  });

  // =========================================================================
  // VITE DEV MIDDLEWARE / PRODUCTION STATIC SERVING
  // =========================================================================
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AI Squat Analysis server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});

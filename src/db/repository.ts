import { and, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { analyses, profiles, skillVersions, videoAssets } from './schema.ts';

export async function upsertProfile(
  userId: string,
  email: string,
  authMethod: 'supabase_otp' | 'email_otp' | 'google_firebase' = 'supabase_otp'
) {
  try {
    const normalizedEmail = email.trim().toLowerCase();
    const existingByEmail = await db
      .select()
      .from(profiles)
      .where(eq(profiles.email, normalizedEmail))
      .limit(1);

    if (existingByEmail.length > 0) {
      const updated = await db
        .update(profiles)
        .set({ lastSignInAt: new Date(), authMethod })
        .where(eq(profiles.id, existingByEmail[0].id))
        .returning();
      return updated[0];
    }

    const inserted = await db
      .insert(profiles)
      .values({
        userId,
        email: normalizedEmail,
        authMethod,
        lastSignInAt: new Date(),
      })
      .onConflictDoUpdate({
        target: profiles.userId,
        set: {
          email: normalizedEmail,
          authMethod,
          lastSignInAt: new Date(),
        },
      })
      .returning();

    return inserted[0];
  } catch (error) {
    console.error('Database profile upsert failed:', error);
    throw new Error('Unable to access user profile right now.', { cause: error });
  }
}

export async function getProfileByUserId(userId: string) {
  try {
    const rows = await db
      .select()
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database getProfileByUserId failed:', error);
    throw new Error('Unable to load user profile.', { cause: error });
  }
}

export async function deleteAccountAndData(ownerUserId: string) {
  try {
    const assets = await db
      .select()
      .from(videoAssets)
      .where(eq(videoAssets.ownerUserId, ownerUserId));

    await db.delete(profiles).where(eq(profiles.userId, ownerUserId));
    return assets;
  } catch (error) {
    console.error('Database account deletion failed:', error);
    throw new Error('Unable to delete account data right now.', { cause: error });
  }
}

export interface SaveAnalysisInput {
  analysisId: string;
  ownerUserId: string;
  filename: string;
  status: string;
  skillId: string;
  skillVersion: string;
  durationS?: number | null;
  fps?: number | null;
  width?: number | null;
  height?: number | null;
  repsDetected: number;
  meetsCount: number;
  doesNotMeetCount: number;
  cannotAssessCount: number;
  processingTimeMs?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  reportJson: unknown;
  observationsJson: unknown;
  isSample?: boolean;
  completedAt?: Date | null;
}

export async function saveAnalysis(input: SaveAnalysisInput) {
  try {
    const rows = await db
      .insert(analyses)
      .values({
        analysisId: input.analysisId,
        ownerUserId: input.ownerUserId,
        filename: input.filename,
        status: input.status,
        skillId: input.skillId,
        skillVersion: input.skillVersion,
        durationS: input.durationS ?? null,
        fps: input.fps ?? null,
        width: input.width ?? null,
        height: input.height ?? null,
        repsDetected: input.repsDetected,
        meetsCount: input.meetsCount,
        doesNotMeetCount: input.doesNotMeetCount,
        cannotAssessCount: input.cannotAssessCount,
        processingTimeMs: input.processingTimeMs ?? null,
        errorCode: input.errorCode ?? null,
        errorMessage: input.errorMessage ?? null,
        reportJson: input.reportJson,
        observationsJson: input.observationsJson,
        isSample: input.isSample ?? false,
        completedAt: input.completedAt ?? new Date(),
      })
      .onConflictDoUpdate({
        target: analyses.analysisId,
        set: {
          status: input.status,
          skillVersion: input.skillVersion,
          repsDetected: input.repsDetected,
          meetsCount: input.meetsCount,
          doesNotMeetCount: input.doesNotMeetCount,
          cannotAssessCount: input.cannotAssessCount,
          processingTimeMs: input.processingTimeMs ?? null,
          errorCode: input.errorCode ?? null,
          errorMessage: input.errorMessage ?? null,
          reportJson: input.reportJson,
          observationsJson: input.observationsJson,
          completedAt: input.completedAt ?? new Date(),
        },
      })
      .returning();

    return rows[0];
  } catch (error) {
    console.error('Database saveAnalysis failed:', error);
    throw new Error('Unable to save analysis record.', { cause: error });
  }
}

export async function saveVideoAsset(input: {
  assetId: string;
  analysisId: string;
  ownerUserId: string;
  storagePath: string;
  assetType: string;
  mimeType?: string;
  sizeBytes?: number;
  retentionExpiresAt: Date;
}) {
  try {
    const rows = await db
      .insert(videoAssets)
      .values({
        assetId: input.assetId,
        analysisId: input.analysisId,
        ownerUserId: input.ownerUserId,
        storagePath: input.storagePath,
        assetType: input.assetType,
        mimeType: input.mimeType ?? null,
        sizeBytes: input.sizeBytes ?? null,
        retentionExpiresAt: input.retentionExpiresAt,
      })
      .returning();
    return rows[0];
  } catch (error) {
    console.error('Database saveVideoAsset failed:', error);
    throw new Error('Unable to record video asset metadata.', { cause: error });
  }
}

export async function listAnalysesForUser(ownerUserId: string) {
  try {
    return await db
      .select({
        analysisId: analyses.analysisId,
        filename: analyses.filename,
        status: analyses.status,
        skillId: analyses.skillId,
        skillVersion: analyses.skillVersion,
        durationS: analyses.durationS,
        repsDetected: analyses.repsDetected,
        meetsCount: analyses.meetsCount,
        doesNotMeetCount: analyses.doesNotMeetCount,
        cannotAssessCount: analyses.cannotAssessCount,
        processingTimeMs: analyses.processingTimeMs,
        errorCode: analyses.errorCode,
        errorMessage: analyses.errorMessage,
        isSample: analyses.isSample,
        createdAt: analyses.createdAt,
        completedAt: analyses.completedAt,
      })
      .from(analyses)
      .where(eq(analyses.ownerUserId, ownerUserId))
      .orderBy(desc(analyses.createdAt))
      .limit(50);
  } catch (error) {
    console.error('Database listAnalysesForUser failed:', error);
    throw new Error('Unable to load your analysis history.', { cause: error });
  }
}

export async function getAnalysisForUser(ownerUserId: string, analysisId: string) {
  try {
    const rows = await db
      .select()
      .from(analyses)
      .where(and(eq(analyses.ownerUserId, ownerUserId), eq(analyses.analysisId, analysisId)))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database getAnalysisForUser failed:', error);
    throw new Error('Unable to retrieve analysis details.', { cause: error });
  }
}

export async function deleteAnalysisForUser(ownerUserId: string, analysisId: string) {
  try {
    const assets = await db
      .select()
      .from(videoAssets)
      .where(and(eq(videoAssets.ownerUserId, ownerUserId), eq(videoAssets.analysisId, analysisId)));

    const deleted = await db
      .delete(analyses)
      .where(and(eq(analyses.ownerUserId, ownerUserId), eq(analyses.analysisId, analysisId)))
      .returning();

    return { deleted: deleted[0] ?? null, assets };
  } catch (error) {
    console.error('Database deleteAnalysisForUser failed:', error);
    throw new Error('Unable to delete analysis.', { cause: error });
  }
}

export async function listSkillVersionsForUser(ownerUserId: string) {
  try {
    return await db
      .select()
      .from(skillVersions)
      .where(eq(skillVersions.ownerUserId, ownerUserId))
      .orderBy(desc(skillVersions.createdAt))
      .limit(20);
  } catch (error) {
    console.error('Database listSkillVersionsForUser failed:', error);
    throw new Error('Unable to load skill revisions.', { cause: error });
  }
}

export async function saveSkillVersionForUser(input: {
  ownerUserId: string;
  skillId: string;
  version: string;
  yamlContent: string;
}) {
  try {
    await db
      .update(skillVersions)
      .set({ isActive: false })
      .where(eq(skillVersions.ownerUserId, input.ownerUserId));

    const inserted = await db
      .insert(skillVersions)
      .values({
        ownerUserId: input.ownerUserId,
        skillId: input.skillId,
        version: input.version,
        yamlContent: input.yamlContent,
        isActive: true,
      })
      .returning();

    return inserted[0];
  } catch (error) {
    console.error('Database saveSkillVersionForUser failed:', error);
    throw new Error('Unable to save skill revision.', { cause: error });
  }
}

export async function getAllUserReportsForAnalytics(ownerUserId: string) {
  try {
    return await db
      .select({
        analysisId: analyses.analysisId,
        status: analyses.status,
        skillVersion: analyses.skillVersion,
        repsDetected: analyses.repsDetected,
        meetsCount: analyses.meetsCount,
        doesNotMeetCount: analyses.doesNotMeetCount,
        cannotAssessCount: analyses.cannotAssessCount,
        processingTimeMs: analyses.processingTimeMs,
        reportJson: analyses.reportJson,
        observationsJson: analyses.observationsJson,
        isSample: analyses.isSample,
        createdAt: analyses.createdAt,
      })
      .from(analyses)
      .where(eq(analyses.ownerUserId, ownerUserId))
      .orderBy(desc(analyses.createdAt))
      .limit(100);
  } catch (error) {
    console.error('Database analytics query failed:', error);
    throw new Error('Unable to calculate analytics summary.', { cause: error });
  }
}

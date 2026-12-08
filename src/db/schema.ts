import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

// PRD Section 10.1 Minimum Customer Data Model: profiles
export const profiles = pgTable('profiles', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().unique(),
  email: text('email').notNull().unique(),
  authMethod: text('auth_method').notNull().default('email_otp'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  lastSignInAt: timestamp('last_sign_in_at').defaultNow().notNull(),
});

// PRD Section 10.1 Minimum Customer Data Model: analyses
export const analyses = pgTable('analyses', {
  id: serial('id').primaryKey(),
  analysisId: text('analysis_id').notNull().unique(),
  ownerUserId: text('owner_user_id')
    .notNull()
    .references(() => profiles.userId, { onDelete: 'cascade' }),
  filename: text('filename').notNull(),
  status: text('status').notNull().default('processing'),
  skillId: text('skill_id').notNull().default('barbell_squat_side_view'),
  skillVersion: text('skill_version').notNull().default('1.1.0'),
  durationS: doublePrecision('duration_s'),
  fps: doublePrecision('fps'),
  width: integer('width'),
  height: integer('height'),
  repsDetected: integer('reps_detected').notNull().default(0),
  meetsCount: integer('meets_count').notNull().default(0),
  doesNotMeetCount: integer('does_not_meet_count').notNull().default(0),
  cannotAssessCount: integer('cannot_assess_count').notNull().default(0),
  processingTimeMs: integer('processing_time_ms'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  reportJson: jsonb('report_json'),
  observationsJson: jsonb('observations_json'),
  isSample: boolean('is_sample').notNull().default(false),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  completedAt: timestamp('completed_at'),
});

// PRD Section 10.1 Minimum Customer Data Model: video_assets
export const videoAssets = pgTable('video_assets', {
  id: serial('id').primaryKey(),
  assetId: text('asset_id').notNull().unique(),
  analysisId: text('analysis_id')
    .notNull()
    .references(() => analyses.analysisId, { onDelete: 'cascade' }),
  ownerUserId: text('owner_user_id')
    .notNull()
    .references(() => profiles.userId, { onDelete: 'cascade' }),
  storagePath: text('storage_path').notNull(),
  assetType: text('asset_type').notNull(),
  mimeType: text('mime_type'),
  sizeBytes: integer('size_bytes'),
  retentionExpiresAt: timestamp('retention_expires_at').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// Versioned, editable squat assessment skills per user
export const skillVersions = pgTable('skill_versions', {
  id: serial('id').primaryKey(),
  ownerUserId: text('owner_user_id')
    .notNull()
    .references(() => profiles.userId, { onDelete: 'cascade' }),
  skillId: text('skill_id').notNull(),
  version: text('version').notNull(),
  yamlContent: text('yaml_content').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const profilesRelations = relations(profiles, ({ many }) => ({
  analyses: many(analyses),
  videoAssets: many(videoAssets),
  skillVersions: many(skillVersions),
}));

export const analysesRelations = relations(analyses, ({ one, many }) => ({
  owner: one(profiles, {
    fields: [analyses.ownerUserId],
    references: [profiles.userId],
  }),
  assets: many(videoAssets),
}));

export const videoAssetsRelations = relations(videoAssets, ({ one }) => ({
  analysis: one(analyses, {
    fields: [videoAssets.analysisId],
    references: [analyses.analysisId],
  }),
  owner: one(profiles, {
    fields: [videoAssets.ownerUserId],
    references: [profiles.userId],
  }),
}));

export const skillVersionsRelations = relations(skillVersions, ({ one }) => ({
  owner: one(profiles, {
    fields: [skillVersions.ownerUserId],
    references: [profiles.userId],
  }),
}));

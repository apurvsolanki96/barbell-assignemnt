import { z } from 'zod';

export const AssessmentStatusSchema = z.enum([
  'Meets standard',
  'Does not meet standard',
  'Cannot assess',
]);

export type AssessmentStatus = z.infer<typeof AssessmentStatusSchema>;

export const Point2DSchema = z.object({
  x: z.number(),
  y: z.number(),
  visibility: z.number().min(0).max(1),
  source: z.enum(['observed', 'estimated']),
});

export type Point2D = z.infer<typeof Point2DSchema>;

export const BarObservationSchema = z.object({
  x: z.number(),
  y: z.number(),
  radiusNorm: z.number().optional(),
  confidence: z.number().min(0).max(1),
  method: z.enum(['plate_circle_tracker', 'sleeve_contrast_tracker', 'unavailable']),
  source: z.enum(['observed', 'estimated', 'unavailable']),
});

export type BarObservation = z.infer<typeof BarObservationSchema>;

export const FrameLandmarksSchema = z.object({
  frameIndex: z.number().int().nonnegative(),
  timestampS: z.number().nonnegative(),
  facing: z.enum(['left', 'right', 'ambiguous']),
  personCount: z.number().int().nonnegative(),
  landmarks: z.object({
    shoulder: Point2DSchema,
    hip: Point2DSchema,
    knee: Point2DSchema,
    ankle: Point2DSchema,
    heel: Point2DSchema,
    footIndex: Point2DSchema,
    ear: Point2DSchema,
    eye: Point2DSchema,
    wrist: Point2DSchema,
  }),
  bar: BarObservationSchema,
});

export type FrameLandmarks = z.infer<typeof FrameLandmarksSchema>;

export const QualityFlagSchema = z.object({
  code: z.enum([
    'NO_PERSON_DETECTED',
    'MULTIPLE_PEOPLE',
    'NON_SIDE_VIEW',
    'OCCLUDED_HIP',
    'OCCLUDED_KNEE',
    'CROPPED_FOOT',
    'LOW_BAR_CONFIDENCE',
    'CAMERA_MOTION',
    'POOR_LIGHTING',
    'INCOMPLETE_REP_EXCLUDED',
    'LOW_FACE_RESOLUTION',
  ]),
  severity: z.enum(['info', 'warning', 'blocking']),
  timestampS: z.number().nullable(),
  message: z.string(),
});

export type QualityFlag = z.infer<typeof QualityFlagSchema>;

export const RepSegmentSchema = z.object({
  repId: z.string(),
  repNumber: z.number().int().positive(),
  startFrame: z.number().int().nonnegative(),
  bottomFrame: z.number().int().nonnegative(),
  endFrame: z.number().int().nonnegative(),
  startTimeS: z.number().nonnegative(),
  bottomTimeS: z.number().nonnegative(),
  endTimeS: z.number().nonnegative(),
  detectionConfidence: z.number().min(0).max(1),
  isComplete: z.boolean(),
});

export type RepSegment = z.infer<typeof RepSegmentSchema>;

export const PipelineObservationsSchema = z.object({
  videoMetadata: z.object({
    filename: z.string(),
    durationS: z.number().positive(),
    fps: z.number().positive(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    sampledFrameCount: z.number().int().nonnegative(),
    sideViewScore: z.number().min(0).max(1),
    cameraStabilityScore: z.number().min(0).max(1),
    facing: z.enum(['left', 'right', 'ambiguous']),
    isCalibratedRealWorld: z.boolean(),
    samplePreset: z.enum(['common_side_view', 'difficult_occluded']).optional(),
  }),
  frames: z.array(FrameLandmarksSchema),
  repetitions: z.array(RepSegmentSchema),
  incompleteReps: z.array(RepSegmentSchema),
  qualityFlags: z.array(QualityFlagSchema),
  telemetrySummary: z.object({
    meanPoseConfidence: z.number().min(0).max(1),
    minRequiredLandmarkConfidence: z.number().min(0).max(1),
    meanBarConfidence: z.number().min(0).max(1),
    barTrackContinuity: z.number().min(0).max(1),
    processingTimeMs: z.number().nonnegative(),
  }),
});

export type PipelineObservations = z.infer<typeof PipelineObservationsSchema>;

export const MeasurementSchema = z.object({
  name: z.string(),
  value: z.number(),
  unit: z.string(),
  frame: z.number().int().nonnegative(),
  timestamp_s: z.number().nonnegative(),
  confidence: z.number().min(0).max(1),
  method: z.string(),
  observed_or_estimated: z.enum(['observed', 'estimated']),
});

export type Measurement = z.infer<typeof MeasurementSchema>;

export const TimestampFrameSchema = z.object({
  timestamp_s: z.number().nonnegative(),
  frame: z.number().int().nonnegative(),
});

export type TimestampFrame = z.infer<typeof TimestampFrameSchema>;

// Exact 15-field Audit JSON Schema (PRD v1.1 FR-10, Section 8)
export const FindingSchema = z.object({
  analysis_id: z.string(),
  skill_version: z.string(),
  repetition_id: z.string(),
  criterion_id: z.string(),
  criterion_name: z.string(),
  source_reference: z.string(),
  status: AssessmentStatusSchema,
  timestamp_frame: TimestampFrameSchema,
  observations: z.array(z.string()),
  measurements: z.array(MeasurementSchema),
  confidence: z.number().min(0).max(1),
  uncertainty_reason: z.string().nullable(),
  explanation: z.string(),
  actionable_feedback: z.string(),
  overlay_references: z.array(z.string()),
});

export type Finding = z.infer<typeof FindingSchema>;

export const REQUIRED_FINDING_FIELDS = [
  'analysis_id',
  'skill_version',
  'repetition_id',
  'criterion_id',
  'criterion_name',
  'source_reference',
  'status',
  'timestamp_frame',
  'observations',
  'measurements',
  'confidence',
  'uncertainty_reason',
  'explanation',
  'actionable_feedback',
  'overlay_references',
] as const;

export const RepetitionReportSchema = z.object({
  rep_id: z.string(),
  start_time_s: z.number().nonnegative(),
  bottom_time_s: z.number().nonnegative(),
  end_time_s: z.number().nonnegative(),
  detection_confidence: z.number().min(0).max(1),
  findings: z.array(FindingSchema),
});

export type RepetitionReport = z.infer<typeof RepetitionReportSchema>;

export const AnalysisReportSchema = z.object({
  analysis_id: z.string(),
  skill_id: z.string(),
  skill_version: z.string(),
  assessment_disclaimer: z.string(),
  summary: z.object({
    reps_detected: z.number().int().nonnegative(),
    incomplete_reps_excluded: z.number().int().nonnegative(),
    meets: z.number().int().nonnegative(),
    does_not_meet: z.number().int().nonnegative(),
    cannot_assess: z.number().int().nonnegative(),
    priority_focus: z.string(),
  }),
  repetitions: z.array(RepetitionReportSchema),
  quality_warnings: z.array(z.string()),
  limitations: z.array(z.string()),
  narrative_grounding: z.object({
    provider: z.enum(['deterministic_only', 'gemini_verified']),
    model: z.string().nullable(),
    consistency_verified: z.boolean(),
    conflict_notes: z.array(z.string()),
  }),
  verification_checks: z.array(
    z.object({
      check: z.string(),
      passed: z.boolean(),
      detail: z.string(),
    })
  ),
});

export type AnalysisReport = z.infer<typeof AnalysisReportSchema>;

export const SkillCriterionSchema = z.object({
  criterion_id: z.string().min(1),
  criterion_name: z.string().min(1),
  enabled: z.boolean(),
  side_view_observability: z.enum([
    'assessable',
    'contextual_observation',
    'partially_assessable',
    'conditional',
    'not_observable_side_view',
  ]),
  source_reference: z.string().min(1),
  required_landmarks: z.array(z.string()),
  requires_bar_track: z.boolean().default(false),
  rule_summary: z.string().min(1),
  enforce_pass_fail: z.boolean().default(true),
  parameters: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])).default({}),
  supported_cues: z.object({
    meets: z.string(),
    does_not_meet: z.string(),
    cannot_assess: z.string(),
  }),
});

export type SkillCriterion = z.infer<typeof SkillCriterionSchema>;

export const SkillDefinitionSchema = z.object({
  skill_id: z.string().min(1),
  skill_version: z.string().min(1),
  name: z.string().min(1),
  reference_document: z.string().min(1),
  disclaimer: z.string().min(1),
  confidence_thresholds: z.object({
    policy_note: z.string(),
    reliable_min: z.number().min(0.1).max(0.99),
    estimated_min: z.number().min(0.1).max(0.99),
    bar_track_continuity_min: z.number().min(0.1).max(0.99),
    side_view_min: z.number().min(0.1).max(0.99),
  }),
  criteria: z.array(SkillCriterionSchema).min(1),
});

export type SkillDefinition = z.infer<typeof SkillDefinitionSchema>;

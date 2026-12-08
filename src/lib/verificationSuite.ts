import {
  DEFAULT_SQUAT_SKILL_JSON,
  getDefaultSkill,
  parseAndValidateSkillJson,
} from '../skills/defaultSquatSkill.ts';
import {
  AnalysisReportSchema,
  REQUIRED_FINDING_FIELDS,
  type FrameLandmarks,
  type PipelineObservations,
} from '../types/assessment.ts';
import { computeTorsoAngleDeg, evaluateSquatObservations } from './ruleEngine.ts';
import {
  deriveQualityFlagsAndTelemetry,
  segmentSquatRepetitions,
  smoothTrustedTracks,
} from './squatGeometry.ts';

export interface VerificationTestResult {
  id: string;
  category: 'Geometry' | 'Rep Segmentation' | 'Rule Outcomes' | 'Schema & Citations' | 'Edge Cases';
  name: string;
  passed: boolean;
  detail: string;
}

// Synthetic test fixture used strictly inside automated verification tests (never shown as mocked user analysis)
function createDeterministicTestFixture(
  preset: 'common_side_view' | 'difficult_occluded'
): PipelineObservations {
  const fps = 12;
  const durationS = preset === 'common_side_view' ? 11.5 : 8.5;
  const totalFrames = Math.floor(durationS * fps);
  const frames: FrameLandmarks[] = [];

  for (let i = 0; i < totalFrames; i++) {
    const t = Number((i / fps).toFixed(2));
    let depthPhase = 0;

    const repWindows =
      preset === 'common_side_view'
        ? [
            { s: 0.8, b: 2.2, e: 3.6, amp: 1.05 },
            { s: 4.2, b: 5.7, e: 7.1, amp: 1.02 },
            { s: 7.8, b: 9.2, e: 10.7, amp: 0.78 },
          ]
        : [
            { s: 0.7, b: 2.3, e: 3.8, amp: 1.0 },
            { s: 4.5, b: 6.0, e: 7.6, amp: 1.02 },
          ];

    for (const w of repWindows) {
      if (t >= w.s && t <= w.e) {
        const half = t <= w.b ? (t - w.s) / (w.b - w.s) : 1 - (t - w.b) / (w.e - w.b);
        depthPhase = w.amp * Math.pow(Math.sin((Math.max(0, Math.min(1, half)) * Math.PI) / 2), 1.55);
      }
    }

    const ankleX = 0.51;
    const ankleY = preset === 'difficult_occluded' ? 0.94 : 0.84;
    const heelX = 0.47;
    const heelY = preset === 'difficult_occluded' ? 0.99 : 0.875;
    const toeX = 0.58;
    const toeY = preset === 'difficult_occluded' ? 0.992 : 0.875;
    const midfootX = (heelX + toeX) / 2;

    const kneeX = 0.51 + depthPhase * 0.095;
    const kneeY = 0.67 + depthPhase * 0.02;
    const hipX = 0.49 - depthPhase * 0.125;
    const hipY = 0.48 + depthPhase * 0.232;

    const isRep3ForwardDrift = preset === 'common_side_view' && t >= 7.8 && t <= 10.7;
    const forwardDrift = isRep3ForwardDrift ? depthPhase * 0.088 : depthPhase * 0.012;
    const shoulderX = 0.515 + forwardDrift;
    const shoulderY = 0.24 + depthPhase * 0.215;

    const earX = shoulderX + 0.02;
    const earY = shoulderY - 0.065;
    const eyeX = earX + 0.025;
    const eyeY = earY - 0.005;
    const wristX = shoulderX - 0.015;
    const wristY = shoulderY - 0.01;

    const isRep2BottomOccluded = preset === 'difficult_occluded' && t >= 5.3 && t <= 6.5;
    const hipVis = isRep2BottomOccluded ? 0.31 : 0.92;
    const kneeVis = preset === 'difficult_occluded' ? 0.84 : 0.94;
    const footVis = preset === 'difficult_occluded' ? 0.34 : 0.91;

    const barX = midfootX + forwardDrift + (preset === 'difficult_occluded' ? Math.sin(i * 0.7) * 0.03 : 0);
    const barY = shoulderY + 0.01;
    const barConf = preset === 'difficult_occluded' ? (t > 2.0 && t < 6.8 ? 0.36 : 0.52) : 0.89;

    frames.push({
      frameIndex: i,
      timestampS: t,
      facing: 'right',
      personCount: 1,
      landmarks: {
        shoulder: { x: Number(shoulderX.toFixed(4)), y: Number(shoulderY.toFixed(4)), visibility: 0.93, source: 'observed' },
        hip: { x: Number(hipX.toFixed(4)), y: Number(hipY.toFixed(4)), visibility: hipVis, source: hipVis >= 0.75 ? 'observed' : 'estimated' },
        knee: { x: Number(kneeX.toFixed(4)), y: Number(kneeY.toFixed(4)), visibility: kneeVis, source: 'observed' },
        ankle: { x: Number(ankleX.toFixed(4)), y: Number(ankleY.toFixed(4)), visibility: preset === 'difficult_occluded' ? 0.58 : 0.92, source: preset === 'difficult_occluded' ? 'estimated' : 'observed' },
        heel: { x: Number(heelX.toFixed(4)), y: Number(heelY.toFixed(4)), visibility: footVis, source: footVis >= 0.75 ? 'observed' : 'estimated' },
        footIndex: { x: Number(toeX.toFixed(4)), y: Number(toeY.toFixed(4)), visibility: footVis, source: footVis >= 0.75 ? 'observed' : 'estimated' },
        ear: { x: Number(earX.toFixed(4)), y: Number(earY.toFixed(4)), visibility: 0.78, source: 'observed' },
        eye: { x: Number(eyeX.toFixed(4)), y: Number(eyeY.toFixed(4)), visibility: 0.72, source: 'estimated' },
        wrist: { x: Number(wristX.toFixed(4)), y: Number(wristY.toFixed(4)), visibility: 0.85, source: 'observed' },
      },
      bar: {
        x: Number(barX.toFixed(4)),
        y: Number(barY.toFixed(4)),
        radiusNorm: 0.075,
        confidence: barConf,
        method: barConf >= 0.5 ? 'plate_circle_tracker' : 'unavailable',
        source: barConf >= 0.75 ? 'observed' : barConf >= 0.5 ? 'estimated' : 'unavailable',
      },
    });
  }

  const smoothed = smoothTrustedTracks(frames);
  const { completeReps, incompleteReps } = segmentSquatRepetitions(smoothed);
  const { qualityFlags, telemetrySummary } = deriveQualityFlagsAndTelemetry(
    smoothed,
    completeReps,
    incompleteReps,
    720,
    preset === 'common_side_view' ? 0.94 : 0.82,
    preset === 'common_side_view' ? 0.96 : 0.78,
    1000
  );

  return {
    videoMetadata: {
      filename: `${preset}.mp4`,
      durationS,
      fps,
      width: 1280,
      height: 720,
      sampledFrameCount: smoothed.length,
      sideViewScore: preset === 'common_side_view' ? 0.94 : 0.82,
      cameraStabilityScore: preset === 'common_side_view' ? 0.96 : 0.78,
      facing: 'right',
      isCalibratedRealWorld: false,
    },
    frames: smoothed,
    repetitions: completeReps,
    incompleteReps,
    qualityFlags,
    telemetrySummary,
  };
}

export function runAutomatedVerificationSuite(): VerificationTestResult[] {
  const results: VerificationTestResult[] = [];
  const defaultSkill = getDefaultSkill();

  // Test 1: External squat_assessment_skill.json v1.1.0 validates all 8 exact PRD criteria
  const skillParse = parseAndValidateSkillJson(DEFAULT_SQUAT_SKILL_JSON);
  const expectedIds = [
    'squat_depth',
    'bar_over_midfoot',
    'back_angle',
    'hip_drive',
    'feet_flat',
    'stance_width_and_toe_angle',
    'knees_parallel_to_feet',
    'eye_gaze',
  ];
  const actualIds = skillParse.ok ? skillParse.skill.criteria.map((c) => c.criterion_id) : [];
  results.push({
    id: 'test_skill_json',
    category: 'Schema & Citations',
    name: 'External squat_assessment_skill.json (v1.1.0) validates all 8 PRD criteria',
    passed:
      skillParse.ok &&
      skillParse.skill.skill_version === '1.1.0' &&
      expectedIds.every((id) => actualIds.includes(id)) &&
      actualIds.length === 8,
    detail: skillParse.ok
      ? `Loaded ${skillParse.skill.skill_id} v${skillParse.skill.skill_version} (${skillParse.skill.criteria.length} criteria).`
      : skillParse.error,
  });

  // Test 2: Rep segmentation detects 3 complete reps with start < bottom < end
  const commonObs = createDeterministicTestFixture('common_side_view');
  const segmented = segmentSquatRepetitions(commonObs.frames);
  results.push({
    id: 'test_rep_segmentation',
    category: 'Rep Segmentation',
    name: 'Detects all 3 complete reps with ordered start < bottom < end timestamps',
    passed:
      segmented.completeReps.length === 3 &&
      segmented.completeReps.every((r) => r.startTimeS < r.bottomTimeS && r.bottomTimeS < r.endTimeS),
    detail: `Detected ${segmented.completeReps.length} reps: ${segmented.completeReps
      .map((r) => `${r.repId}(${r.startTimeS}s→${r.bottomTimeS}s→${r.endTimeS}s)`)
      .join(', ')}`,
  });

  // Test 3: Torso angle geometry
  const sampleBottomFrame = commonObs.frames[segmented.completeReps[0].bottomFrame];
  const torsoAngle = computeTorsoAngleDeg(sampleBottomFrame);
  results.push({
    id: 'test_torso_geometry',
    category: 'Geometry',
    name: 'Computes realistic torso-to-floor inclination angle in degrees',
    passed: torsoAngle >= 25 && torsoAngle <= 75,
    detail: `Rep 1 bottom torso angle measured at ${torsoAngle.toFixed(1)}° relative to floor.`,
  });

  // Test 4: Deterministic depth evaluation with exact strict statuses
  const commonEval1 = evaluateSquatObservations('test_common_1', commonObs, defaultSkill);
  const commonEval2 = evaluateSquatObservations('test_common_1', commonObs, defaultSkill);
  const isDeterministic = JSON.stringify(commonEval1) === JSON.stringify(commonEval2);
  let depthCheckPassed = false;
  let depthDetail = '';
  if (commonEval1.ok) {
    const r1Depth = commonEval1.report.repetitions[0]?.findings.find((f) => f.criterion_id === 'squat_depth');
    const r3Depth = commonEval1.report.repetitions[2]?.findings.find((f) => f.criterion_id === 'squat_depth');
    depthCheckPassed =
      isDeterministic &&
      r1Depth?.status === 'Meets standard' &&
      r3Depth?.status === 'Does not meet standard';
    depthDetail = `Determinism: ${isDeterministic}. Rep 1="${r1Depth?.status}", Rep 3="${r3Depth?.status}".`;
  }
  results.push({
    id: 'test_deterministic_depth',
    category: 'Rule Outcomes',
    name: 'Deterministic depth evaluation returns exact strict statuses',
    passed: depthCheckPassed,
    detail: depthDetail || 'Evaluation failed unexpectedly.',
  });

  // Test 5: Side-view non-observable criteria MUST default to "Cannot assess"
  let frontalGated = false;
  if (commonEval1.ok) {
    const frontalIds = ['stance_width_and_toe_angle', 'knees_parallel_to_feet', 'eye_gaze'];
    const frontalFindings = commonEval1.report.repetitions
      .flatMap((r) => r.findings)
      .filter((f) => frontalIds.includes(f.criterion_id));
    frontalGated =
      frontalFindings.length === 9 &&
      frontalFindings.every(
        (f) => f.status === 'Cannot assess' && f.source_reference.includes('Reference') && Boolean(f.uncertainty_reason)
      );
  }
  results.push({
    id: 'test_frontal_cannot_assess',
    category: 'Rule Outcomes',
    name: 'Frontal-only criteria and low-res eye gaze default to "Cannot assess"',
    passed: frontalGated,
    detail: frontalGated
      ? 'All 9 non-observable/low-res findings returned "Cannot assess" with uncertainty_reason & citations.'
      : 'One or more non-observable criteria were improperly evaluated.',
  });

  // Test 6: Occluded hip, cropped foot, low bar continuity return "Cannot assess"
  const difficultObs = createDeterministicTestFixture('difficult_occluded');
  const difficultEval = evaluateSquatObservations('test_difficult_1', difficultObs, defaultSkill);
  let occlusionPassed = false;
  let occlusionDetail = '';
  if (difficultEval.ok) {
    const rep2Depth = difficultEval.report.repetitions[1]?.findings.find((f) => f.criterion_id === 'squat_depth');
    const rep1Bar = difficultEval.report.repetitions[0]?.findings.find((f) => f.criterion_id === 'bar_over_midfoot');
    const rep1Feet = difficultEval.report.repetitions[0]?.findings.find((f) => f.criterion_id === 'feet_flat');
    occlusionPassed =
      rep2Depth?.status === 'Cannot assess' &&
      rep1Bar?.status === 'Cannot assess' &&
      rep1Feet?.status === 'Cannot assess';
    occlusionDetail = `Rep 2 occluded hip="${rep2Depth?.status}", cropped foot bar="${rep1Bar?.status}", feet="${rep1Feet?.status}".`;
  }
  results.push({
    id: 'test_difficult_occlusion',
    category: 'Edge Cases',
    name: 'Occluded hip, cropped foot, and unreliable bar return "Cannot assess"',
    passed: occlusionPassed,
    detail: occlusionDetail,
  });

  // Test 7: Exact 15-field audit JSON schema on every finding
  let exact15Passed = false;
  if (commonEval1.ok) {
    const allFindings = commonEval1.report.repetitions.flatMap((r) => r.findings);
    exact15Passed =
      AnalysisReportSchema.safeParse(commonEval1.report).success &&
      allFindings.every((f) => {
        const keys = Object.keys(f);
        return (
          keys.length === 15 &&
          REQUIRED_FINDING_FIELDS.every((k) => k in f) &&
          f.measurements.every((m) => m.unit !== 'cm' && m.unit !== 'mm')
        );
      });
  }
  results.push({
    id: 'test_15_field_schema',
    category: 'Schema & Citations',
    name: 'Every finding object strictly contains all 15 required PRD audit fields',
    passed: exact15Passed,
    detail: exact15Passed
      ? 'All findings passed exact 15-field schema audit and uncalibrated unit check.'
      : 'Finding objects did not match exact 15-field schema.',
  });

  // Test 8: No person / no complete rep fails gracefully with zero coaching findings
  const emptyObs = {
    ...commonObs,
    frames: [],
    repetitions: [],
    qualityFlags: [
      {
        code: 'NO_PERSON_DETECTED' as const,
        severity: 'blocking' as const,
        timestampS: null,
        message: 'No lifter detected.',
      },
    ],
  };
  const emptyEval = evaluateSquatObservations('test_empty', emptyObs, defaultSkill);
  results.push({
    id: 'test_no_person_failure',
    category: 'Edge Cases',
    name: 'No-person video returns graceful failure without coaching findings',
    passed: !emptyEval.ok && emptyEval.errorCode === 'NO_PERSON_DETECTED',
    detail: !emptyEval.ok ? `Returned ${emptyEval.errorCode}: ${emptyEval.errorMessage}` : 'Unexpectedly succeeded.',
  });

  // Test 9: Single-rep 10s clip with >70% standing time segments cleanly
  const singleRepFrames = commonObs.frames.slice(0, 100).map((f, idx) => {
    const t = Number((idx / 10).toFixed(2));
    const inSquat = t >= 1.8 && t <= 4.6;
    const phase = inSquat ? Math.sin(((t - 1.8) / 2.8) * Math.PI) : 0;
    return {
      ...f,
      frameIndex: idx,
      timestampS: t,
      landmarks: {
        ...f.landmarks,
        hip: { ...f.landmarks.hip, y: Number((0.46 + phase * 0.2).toFixed(4)) },
      },
    };
  });
  const singleSegmented = segmentSquatRepetitions(singleRepFrames);
  results.push({
    id: 'test_single_rep_long_standing',
    category: 'Rep Segmentation',
    name: 'Detects single complete rep inside a 10s clip with >70% standing time',
    passed:
      singleSegmented.completeReps.length === 1 &&
      singleSegmented.completeReps[0].bottomTimeS >= 2.6 &&
      singleSegmented.completeReps[0].bottomTimeS <= 3.6,
    detail: `Detected ${singleSegmented.completeReps.length} rep(s): ${singleSegmented.completeReps
      .map((r) => `${r.startTimeS}s→${r.bottomTimeS}s→${r.endTimeS}s`)
      .join(', ')}`,
  });

  return results;
}

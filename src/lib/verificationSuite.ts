import { DEFAULT_SQUAT_SKILL_YAML, getDefaultSkill, parseAndValidateSkillYaml } from '../skills/defaultSquatSkill.ts';
import { computeTorsoAngleDeg, evaluateSquatObservations } from './ruleEngine.ts';
import { segmentSquatRepetitions } from './squatGeometry.ts';
import { buildEvaluationSampleObservations } from './videoPipeline.ts';
import { AnalysisReportSchema } from '../types/assessment.ts';

export interface VerificationTestResult {
  id: string;
  category: 'Geometry' | 'Rep Segmentation' | 'Rule Outcomes' | 'Schema & Citations' | 'Edge Cases';
  name: string;
  passed: boolean;
  detail: string;
}

export function runAutomatedVerificationSuite(): VerificationTestResult[] {
  const results: VerificationTestResult[] = [];
  const defaultSkill = getDefaultSkill();

  // Test 1: Skill YAML parses & validates cleanly
  const skillParse = parseAndValidateSkillYaml(DEFAULT_SQUAT_SKILL_YAML);
  results.push({
    id: 'test_skill_yaml',
    category: 'Schema & Citations',
    name: 'External YAML skill parses and validates 9 documented criteria',
    passed: skillParse.ok && skillParse.skill.criteria.length === 9,
    detail: skillParse.ok
      ? `Loaded ${skillParse.skill.skill_id} v${skillParse.skill.version} (${skillParse.skill.criteria.length} criteria).`
      : skillParse.error,
  });

  // Test 2: Rep segmentation detects 3 complete reps on common sample
  const commonObs = buildEvaluationSampleObservations('common_side_view');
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

  // Test 3: Torso angle geometry check
  const sampleBottomFrame = commonObs.frames[segmented.completeReps[0].bottomFrame];
  const torsoAngle = computeTorsoAngleDeg(sampleBottomFrame);
  results.push({
    id: 'test_torso_geometry',
    category: 'Geometry',
    name: 'Computes realistic torso-to-floor inclination angle in degrees',
    passed: torsoAngle >= 25 && torsoAngle <= 75,
    detail: `Rep 1 bottom torso angle measured at ${torsoAngle.toFixed(1)}° relative to floor.`,
  });

  // Test 4: Deterministic rule outcomes on common sample (Rep 1 & 2 meet depth, Rep 3 fails depth)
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
      r1Depth?.status === 'MEETS_STANDARD' &&
      r3Depth?.status === 'DOES_NOT_MEET_STANDARD';
    depthDetail = `Determinism: ${isDeterministic}. Rep 1 depth=${r1Depth?.status}, Rep 3 depth=${r3Depth?.status}.`;
  }
  results.push({
    id: 'test_deterministic_depth',
    category: 'Rule Outcomes',
    name: 'Deterministic depth evaluation separates below-parallel from high reps',
    passed: depthCheckPassed,
    detail: depthDetail || 'Evaluation failed unexpectedly.',
  });

  // Test 5: Side-view frontal-only criteria MUST return CANNOT_ASSESS
  let frontalGated = false;
  if (commonEval1.ok) {
    const frontalIds = ['stance_width', 'toe_angle', 'knees_track_feet'];
    const frontalFindings = commonEval1.report.repetitions
      .flatMap((r) => r.findings)
      .filter((f) => frontalIds.includes(f.criterion_id));
    frontalGated =
      frontalFindings.length === 9 &&
      frontalFindings.every((f) => f.status === 'CANNOT_ASSESS' && f.source_reference.includes('Reference'));
  }
  results.push({
    id: 'test_frontal_cannot_assess',
    category: 'Rule Outcomes',
    name: 'Stance width, toe angle, and knee tracking default to CANNOT_ASSESS from side view',
    passed: frontalGated,
    detail: frontalGated
      ? 'All 9 side-view frontal criteria findings returned CANNOT_ASSESS with citations.'
      : 'One or more frontal criteria were improperly judged from side view.',
  });

  // Test 6: Difficult sample triggers CANNOT_ASSESS on occluded hip & cropped foot (never guesses!)
  const difficultObs = buildEvaluationSampleObservations('difficult_occluded');
  const difficultEval = evaluateSquatObservations('test_difficult_1', difficultObs, defaultSkill);
  let occlusionPassed = false;
  let occlusionDetail = '';
  if (difficultEval.ok) {
    const rep2Depth = difficultEval.report.repetitions[1]?.findings.find(
      (f) => f.criterion_id === 'squat_depth'
    );
    const rep1Bar = difficultEval.report.repetitions[0]?.findings.find(
      (f) => f.criterion_id === 'bar_midfoot'
    );
    const rep1Feet = difficultEval.report.repetitions[0]?.findings.find(
      (f) => f.criterion_id === 'feet_flat'
    );
    occlusionPassed =
      rep2Depth?.status === 'CANNOT_ASSESS' &&
      rep1Bar?.status === 'CANNOT_ASSESS' &&
      rep1Feet?.status === 'CANNOT_ASSESS';
    occlusionDetail = `Rep 2 occluded hip depth=${rep2Depth?.status}, cropped foot bar=${rep1Bar?.status}, feet=${rep1Feet?.status}.`;
  }
  results.push({
    id: 'test_difficult_occlusion',
    category: 'Edge Cases',
    name: 'Occluded hip and cropped foot produce CANNOT_ASSESS rather than guessed pass/fail',
    passed: occlusionPassed,
    detail: occlusionDetail,
  });

  // Test 7: Output JSON contract schema validation & no uncalibrated cm units
  const schemaValid =
    commonEval1.ok &&
    AnalysisReportSchema.safeParse(commonEval1.report).success &&
    commonEval1.report.repetitions
      .flatMap((r) => r.findings)
      .every((f) => f.evidence.measurements.every((m) => m.unit !== 'cm'));
  results.push({
    id: 'test_output_schema',
    category: 'Schema & Citations',
    name: 'Analysis report conforms to strict JSON output contract with no uncalibrated cm units',
    passed: schemaValid,
    detail: schemaValid
      ? 'Passed Zod output contract validation and uncalibrated unit audit.'
      : 'Report failed output schema or unit audit.',
  });

  // Test 8: No person detected fails gracefully with analysis-level error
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
    name: 'No-person video returns analysis-level failure instead of fabricated coaching',
    passed: !emptyEval.ok && emptyEval.errorCode === 'NO_PERSON_DETECTED',
    detail: !emptyEval.ok ? `Returned ${emptyEval.errorCode}: ${emptyEval.errorMessage}` : 'Unexpectedly succeeded.',
  });

  // Test 9: Single-rep 10s clip with >70% standing time segments cleanly
  const singleRepFrames = commonObs.frames.slice(0, 100).map((f, idx) => {
    const t = Number((idx / 10).toFixed(2));
    // Standing 0..1.8s, 1 squat rep 1.8..4.6s (bottom at 3.1s), standing 4.6..10.0s
    const inSquat = t >= 1.8 && t <= 4.6;
    const phase = inSquat
      ? Math.sin(((t - 1.8) / 2.8) * Math.PI)
      : 0;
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

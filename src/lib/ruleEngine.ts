import {
  AnalysisReportSchema,
  type AnalysisReport,
  type AssessmentStatus,
  type Finding,
  type FrameLandmarks,
  type Measurement,
  type PipelineObservations,
  type RepSegment,
  type RepetitionReport,
  type SkillCriterion,
  type SkillDefinition,
} from '../types/assessment.ts';

function round(val: number, decimals = 3): number {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function formatTime(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

export function computeTorsoAngleDeg(frame: FrameLandmarks): number {
  const dx = Math.abs(frame.landmarks.shoulder.x - frame.landmarks.hip.x);
  const dy = Math.abs(frame.landmarks.hip.y - frame.landmarks.shoulder.y);
  // Angle relative to horizontal floor plane (90 deg = completely vertical upright, 0 deg = horizontal)
  return (Math.atan2(dy, Math.max(dx, 1e-5)) * 180) / Math.PI;
}

export function computeMidfootX(frame: FrameLandmarks): { midfootX: number; footLengthNorm: number } {
  const heelX = frame.landmarks.heel.x;
  const toeX = frame.landmarks.footIndex.x;
  const ankleX = frame.landmarks.ankle.x;
  const footSpan = Math.abs(toeX - heelX);
  const midfootX = footSpan > 0.015 ? (heelX + toeX) / 2 : ankleX;
  return {
    midfootX,
    footLengthNorm: Math.max(footSpan, 0.06),
  };
}

function weakestLandmarkConfidence(
  frame: FrameLandmarks,
  landmarkKeys: string[]
): { minConfidence: number; weakestName: string | null } {
  if (landmarkKeys.length === 0) {
    return { minConfidence: 1, weakestName: null };
  }
  let minConfidence = 1;
  let weakestName: string | null = null;
  for (const key of landmarkKeys) {
    const pt = frame.landmarks[key as keyof FrameLandmarks['landmarks']];
    if (!pt) {
      return { minConfidence: 0, weakestName: key };
    }
    if (pt.visibility < minConfidence) {
      minConfidence = pt.visibility;
      weakestName = key;
    }
  }
  return { minConfidence: round(minConfidence, 2), weakestName };
}

function evaluateCriterionForRep(
  analysisId: string,
  rep: RepSegment,
  criterion: SkillCriterion,
  observations: PipelineObservations,
  skill: SkillDefinition
): Finding {
  const frames = observations.frames;
  const bottomFrame = frames[rep.bottomFrame] ?? frames[0];
  const repFrames = frames.slice(rep.startFrame, Math.min(rep.endFrame + 1, frames.length));
  const policy = skill.confidence_policy;
  const videoH = observations.videoMetadata.height;
  const videoW = observations.videoMetadata.width;

  const baseFinding = {
    analysis_id: analysisId,
    skill_version: skill.version,
    repetition_id: rep.repId,
    criterion_id: criterion.criterion_id,
    criterion_name: criterion.criterion_name,
    source_reference: criterion.source.citation_label,
    source: {
      reference_page: criterion.source.reference_page,
      section: criterion.source.section,
    },
  };

  // 1. Non-observable from side view
  if (criterion.side_view_observability === 'not_observable_side_view') {
    return {
      ...baseFinding,
      status: 'CANNOT_ASSESS',
      deterministic_status: 'CANNOT_ASSESS',
      evidence: {
        timestamp_s: round(rep.bottomTimeS, 2),
        frame: rep.bottomFrame,
        observations: [
          'Input recording is a side-view clip; frontal/overhead geometry is absent.',
        ],
        measurements: [],
      },
      confidence: 0,
      uncertainty_reason:
        'Criterion requires frontal or oblique camera geometry and is not observable from a pure side view.',
      explanation: `${criterion.criterion_name} cannot be verified from a pure side-view recording because lateral alignment is foreshortened.`,
      actionable_feedback: criterion.supported_cues.cannot_assess,
      overlay_references: [],
    };
  }

  // 2. Camera perspective check
  if (observations.videoMetadata.sideViewScore < policy.side_view_min) {
    return {
      ...baseFinding,
      status: 'CANNOT_ASSESS',
      deterministic_status: 'CANNOT_ASSESS',
      evidence: {
        timestamp_s: round(rep.bottomTimeS, 2),
        frame: rep.bottomFrame,
        observations: [
          `Side-view alignment score (${round(observations.videoMetadata.sideViewScore, 2)}) is below the configured side-view gate (${policy.side_view_min}).`,
        ],
        measurements: [],
      },
      confidence: round(observations.videoMetadata.sideViewScore, 2),
      uncertainty_reason: 'Camera perspective is not sufficiently side-on for valid sagittal geometry.',
      explanation: `Cannot assess ${criterion.criterion_name.toLowerCase()} because the camera angle appears oblique or front-facing rather than side-on.`,
      actionable_feedback: 'Place the camera level and directly perpendicular to the lifter side profile.',
      overlay_references: [],
    };
  }

  // 3. Check required landmarks at bottom (and across rep if temporal)
  const bottomCheck = weakestLandmarkConfidence(bottomFrame, criterion.required_landmarks);
  const footCroppedFlag = observations.qualityFlags.find((f) => f.code === 'CROPPED_FOOT');

  // --- CRITERION: squat_depth ---
  if (criterion.criterion_id === 'squat_depth') {
    const hip = bottomFrame.landmarks.hip;
    const knee = bottomFrame.landmarks.knee;
    const minDrop = Number(criterion.parameters.min_hip_below_patella_norm ?? 0.005);
    const hipBelowPatellaNorm = hip.y - knee.y; // positive => hip is lower on screen (deeper)
    const hipBelowPatellaPx = hipBelowPatellaNorm * videoH;

    const measurements: Measurement[] = [
      {
        name: 'hip_vs_patella_vertical_delta',
        value: round(hipBelowPatellaNorm, 4),
        unit: 'norm_frame_height',
        frame: rep.bottomFrame,
        timestamp_s: round(rep.bottomTimeS, 2),
        confidence: bottomCheck.minConfidence,
        method: 'mediapipe_pose_hip_knee_y_diff',
        observed_or_estimated:
          hip.source === 'observed' && knee.source === 'observed' ? 'observed' : 'estimated',
      },
      {
        name: 'hip_vs_patella_vertical_delta_px',
        value: round(hipBelowPatellaPx, 1),
        unit: 'px',
        frame: rep.bottomFrame,
        timestamp_s: round(rep.bottomTimeS, 2),
        confidence: bottomCheck.minConfidence,
        method: 'pixel_space_uncalibrated',
        observed_or_estimated:
          hip.source === 'observed' && knee.source === 'observed' ? 'observed' : 'estimated',
      },
    ];

    if (bottomCheck.minConfidence < policy.reliable_min) {
      const missingPoint = bottomCheck.weakestName ?? 'hip/knee';
      return {
        ...baseFinding,
        status: 'CANNOT_ASSESS',
        deterministic_status: 'CANNOT_ASSESS',
        evidence: {
          timestamp_s: round(rep.bottomTimeS, 2),
          frame: rep.bottomFrame,
          observations: [
            `Bottom timestamp ${formatTime(rep.bottomTimeS)}; weakest required landmark (${missingPoint}) visibility is ${bottomCheck.minConfidence.toFixed(2)} (below configured gate ${policy.reliable_min.toFixed(2)}).`,
          ],
          measurements,
        },
        confidence: bottomCheck.minConfidence,
        uncertainty_reason: `The ${missingPoint} landmark has low visibility (${bottomCheck.minConfidence.toFixed(2)}) or occlusion at the bottom position (${formatTime(rep.bottomTimeS)}).`,
        explanation: `Cannot assess squat depth because the ${missingPoint} landmark is obscured or low-confidence at the bottom position (${formatTime(rep.bottomTimeS)}), preventing verification against the patella level.`,
        actionable_feedback: criterion.supported_cues.cannot_assess,
        overlay_references: ['hip_point', 'knee_point', 'depth_horizontal_line'],
      };
    }

    const meets = hipBelowPatellaNorm >= minDrop;
    const status: AssessmentStatus = meets ? 'MEETS_STANDARD' : 'DOES_NOT_MEET_STANDARD';
    return {
      ...baseFinding,
      status,
      deterministic_status: status,
      evidence: {
        timestamp_s: round(rep.bottomTimeS, 2),
        frame: rep.bottomFrame,
        observations: [
          meets
            ? `The tracked hip estimate appears below the tracked knee/patella level at ${formatTime(rep.bottomTimeS)} (+${round(hipBelowPatellaPx, 1)} px below patella estimate).`
            : `The tracked hip estimate remains above or level with the tracked knee/patella level at ${formatTime(rep.bottomTimeS)} (${round(hipBelowPatellaPx, 1)} px relative to patella estimate).`,
          'Note: Pose hip/knee landmarks estimate anatomical hip crease and top of patella; visually confirm on the bottom frame.',
        ],
        measurements,
      },
      confidence: bottomCheck.minConfidence,
      uncertainty_reason:
        hip.source === 'estimated' || knee.source === 'estimated'
          ? 'One or more landmarks were temporally smoothed/estimated.'
          : null,
      explanation: meets
        ? `At ${formatTime(rep.bottomTimeS)}, the tracked hip estimate descends below the tracked knee/patella line, matching the reference depth standard.`
        : `At ${formatTime(rep.bottomTimeS)}, the tracked hip estimate does not drop below the tracked knee/patella line as described in the reference.`,
      actionable_feedback: meets
        ? criterion.supported_cues.meets
        : criterion.supported_cues.does_not_meet,
      overlay_references: ['hip_point', 'knee_point', 'depth_horizontal_line'],
    };
  }

  // --- CRITERION: bar_midfoot ---
  if (criterion.criterion_id === 'bar_midfoot') {
    if (footCroppedFlag || bottomCheck.minConfidence < policy.reliable_min) {
      return {
        ...baseFinding,
        status: 'CANNOT_ASSESS',
        deterministic_status: 'CANNOT_ASSESS',
        evidence: {
          timestamp_s: round(rep.bottomTimeS, 2),
          frame: rep.bottomFrame,
          observations: [
            footCroppedFlag
              ? `Foot landmarks appear cropped or out of frame (${footCroppedFlag.message}).`
              : `Foot landmark (${bottomCheck.weakestName}) confidence ${bottomCheck.minConfidence.toFixed(2)} is below configured gate ${policy.reliable_min.toFixed(2)}.`,
          ],
          measurements: [],
        },
        confidence: bottomCheck.minConfidence,
        uncertainty_reason: footCroppedFlag
          ? 'Foot is cropped or outside frame, so midfoot reference line cannot be established.'
          : `Foot landmark (${bottomCheck.weakestName}) visibility is insufficient to estimate midfoot.`,
        explanation:
          'Cannot assess barbell alignment over midfoot because the foot landmarks needed to establish the midfoot plumbline are cropped or unreliable.',
        actionable_feedback: criterion.supported_cues.cannot_assess,
        overlay_references: ['midfoot_plumbline', 'bar_path'],
      };
    }

    const validBarFrames = repFrames.filter(
      (f) => f.bar.method !== 'unavailable' && f.bar.confidence >= policy.reliable_min
    );
    const continuity = repFrames.length > 0 ? validBarFrames.length / repFrames.length : 0;
    const minBarConf =
      validBarFrames.length > 0
        ? Math.min(...validBarFrames.map((f) => f.bar.confidence))
        : 0;

    if (continuity < policy.bar_track_continuity_min || validBarFrames.length < 3) {
      return {
        ...baseFinding,
        status: 'CANNOT_ASSESS',
        deterministic_status: 'CANNOT_ASSESS',
        evidence: {
          timestamp_s: round(rep.bottomTimeS, 2),
          frame: rep.bottomFrame,
          observations: [
            `Barbell track continuity across ${rep.repId} is ${Math.round(continuity * 100)}% (below configured gate ${Math.round(policy.bar_track_continuity_min * 100)}%).`,
            'Bar position was not substituted from shoulder landmarks.',
          ],
          measurements: [
            {
              name: 'bar_track_continuity',
              value: round(continuity, 2),
              unit: 'ratio',
              frame: rep.bottomFrame,
              timestamp_s: round(rep.bottomTimeS, 2),
              confidence: round(minBarConf, 2),
              method: 'plate_sleeve_tracker',
              observed_or_estimated: 'estimated',
            },
          ],
        },
        confidence: round(Math.min(continuity, minBarConf), 2),
        uncertainty_reason:
          'Barbell detection was lost or interfered with by plates/rack; bar path cannot be reliably verified.',
        explanation: `Cannot assess bar-over-midfoot alignment for ${rep.repId} because the barbell track was unreliable or obscured (${Math.round(continuity * 100)}% continuity).`,
        actionable_feedback: criterion.supported_cues.cannot_assess,
        overlay_references: ['midfoot_plumbline', 'bar_path'],
      };
    }

    const { midfootX, footLengthNorm } = computeMidfootX(bottomFrame);
    let maxAbsDevNorm = 0;
    let maxDevSigned = 0;
    let peakDevFrame = bottomFrame;

    for (const f of validBarFrames) {
      const signed = f.bar.x - midfootX;
      // Positive anterior deviation depends on facing direction
      const anteriorSigned = f.facing === 'right' ? signed : -signed;
      if (Math.abs(anteriorSigned) > maxAbsDevNorm) {
        maxAbsDevNorm = Math.abs(anteriorSigned);
        maxDevSigned = anteriorSigned;
        peakDevFrame = f;
      }
    }

    const deviationFootRatio = maxAbsDevNorm / footLengthNorm;
    const deviationPx = maxAbsDevNorm * videoW;
    const direction = maxDevSigned >= 0 ? 'anterior (forward)' : 'posterior (backward)';
    const maxAllowedRatio = Number(criterion.parameters.max_deviation_foot_ratio ?? 0.65);
    const meets = deviationFootRatio <= maxAllowedRatio;
    const status: AssessmentStatus = meets ? 'MEETS_STANDARD' : 'DOES_NOT_MEET_STANDARD';
    const combinedConf = round(Math.min(bottomCheck.minConfidence, minBarConf), 2);

    const measurements: Measurement[] = [
      {
        name: 'max_bar_midfoot_horizontal_deviation',
        value: round(deviationFootRatio, 2),
        unit: 'foot_lengths',
        frame: peakDevFrame.frameIndex,
        timestamp_s: round(peakDevFrame.timestampS, 2),
        confidence: combinedConf,
        method: peakDevFrame.bar.method,
        observed_or_estimated: peakDevFrame.bar.source === 'observed' ? 'observed' : 'estimated',
      },
      {
        name: 'max_bar_midfoot_deviation_px',
        value: round(deviationPx, 1),
        unit: 'px',
        frame: peakDevFrame.frameIndex,
        timestamp_s: round(peakDevFrame.timestampS, 2),
        confidence: combinedConf,
        method: 'pixel_space_uncalibrated',
        observed_or_estimated: 'estimated',
      },
    ];

    return {
      ...baseFinding,
      status,
      deterministic_status: status,
      evidence: {
        timestamp_s: round(peakDevFrame.timestampS, 2),
        frame: peakDevFrame.frameIndex,
        observations: [
          `Peak ${direction} bar offset relative to estimated midfoot occurred at ${formatTime(peakDevFrame.timestampS)} (${round(deviationFootRatio, 2)} foot-lengths / ${round(deviationPx, 1)} px, uncalibrated).`,
          `Bar track continuity across repetition: ${Math.round(continuity * 100)}%.`,
        ],
        measurements,
      },
      confidence: combinedConf,
      uncertainty_reason: null,
      explanation: meets
        ? `The tracked barbell path stays vertically centered around the estimated midfoot throughout ${rep.repId}, peaking at ${round(deviationFootRatio, 2)} foot-lengths offset.`
        : `Observed ${direction} bar deviation relative to estimated midfoot at ${formatTime(peakDevFrame.timestampS)} (${round(deviationFootRatio, 2)} foot-lengths / ${round(deviationPx, 1)} px).`,
      actionable_feedback: meets
        ? criterion.supported_cues.meets
        : criterion.supported_cues.does_not_meet,
      overlay_references: ['midfoot_plumbline', 'bar_path'],
    };
  }

  // --- CRITERION: back_angle_observation ---
  if (criterion.criterion_id === 'back_angle_observation') {
    const torsoDeg = computeTorsoAngleDeg(bottomFrame);
    const measurements: Measurement[] = [
      {
        name: 'torso_to_floor_angle_at_bottom',
        value: round(torsoDeg, 1),
        unit: 'deg',
        frame: rep.bottomFrame,
        timestamp_s: round(rep.bottomTimeS, 2),
        confidence: bottomCheck.minConfidence,
        method: 'shoulder_hip_horizontal_vector',
        observed_or_estimated:
          bottomFrame.landmarks.shoulder.source === 'observed' &&
          bottomFrame.landmarks.hip.source === 'observed'
            ? 'observed'
            : 'estimated',
      },
    ];

    if (bottomCheck.minConfidence < policy.reliable_min) {
      return {
        ...baseFinding,
        status: 'CANNOT_ASSESS',
        deterministic_status: 'CANNOT_ASSESS',
        evidence: {
          timestamp_s: round(rep.bottomTimeS, 2),
          frame: rep.bottomFrame,
          observations: [
            `Weakest torso landmark (${bottomCheck.weakestName}) confidence ${bottomCheck.minConfidence.toFixed(2)} is below ${policy.reliable_min.toFixed(2)}.`,
          ],
          measurements,
        },
        confidence: bottomCheck.minConfidence,
        uncertainty_reason: `Torso plane cannot be reliably established because ${bottomCheck.weakestName} visibility is low at ${formatTime(rep.bottomTimeS)}.`,
        explanation: `Cannot measure back angle at ${formatTime(rep.bottomTimeS)} because the ${bottomCheck.weakestName} landmark is not reliably tracked.`,
        actionable_feedback: criterion.supported_cues.cannot_assess,
        overlay_references: ['torso_vector'],
      };
    }

    // By default in v1.1.0, enforce_pass_fail is false so ~45° is never treated as a universal pass/fail threshold!
    if (!criterion.enforce_pass_fail) {
      return {
        ...baseFinding,
        status: 'MEETS_STANDARD',
        deterministic_status: 'MEETS_STANDARD',
        evidence: {
          timestamp_s: round(rep.bottomTimeS, 2),
          frame: rep.bottomFrame,
          observations: [
            `Observed torso-to-floor inclination at bottom (${formatTime(rep.bottomTimeS)}): ${round(torsoDeg, 1)}° from horizontal.`,
            'Contextual note: Reference mentions ~45° as a teaching illustration, not a universal pass/fail cutoff across anthropometries and bar placements.',
          ],
          measurements,
        },
        confidence: bottomCheck.minConfidence,
        uncertainty_reason:
          'Reported as a contextual biomechanical observation; back angle varies validly with femur length and bar position.',
        explanation: `Observed torso-to-floor angle is ${round(torsoDeg, 1)}° at ${formatTime(rep.bottomTimeS)}. Because the reference describes ~45° contextually rather than as a universal cutoff, this measurement is logged without an arbitrary pass/fail threshold.`,
        actionable_feedback: criterion.supported_cues.meets,
        overlay_references: ['torso_vector'],
      };
    }

    // If user explicitly edits skill YAML to set enforce_pass_fail: true
    const minDeg = Number(criterion.parameters.custom_min_deg ?? 30);
    const maxDeg = Number(criterion.parameters.custom_max_deg ?? 68);
    const meets = torsoDeg >= minDeg && torsoDeg <= maxDeg;
    const status: AssessmentStatus = meets ? 'MEETS_STANDARD' : 'DOES_NOT_MEET_STANDARD';
    return {
      ...baseFinding,
      status,
      deterministic_status: status,
      evidence: {
        timestamp_s: round(rep.bottomTimeS, 2),
        frame: rep.bottomFrame,
        observations: [
          `Observed torso-to-floor angle at bottom (${formatTime(rep.bottomTimeS)}): ${round(torsoDeg, 1)}° (custom skill band ${minDeg}°–${maxDeg}°).`,
        ],
        measurements,
      },
      confidence: bottomCheck.minConfidence,
      uncertainty_reason: null,
      explanation: meets
        ? `Observed torso-to-floor angle (${round(torsoDeg, 1)}°) at ${formatTime(rep.bottomTimeS)} falls within the active skill revision range (${minDeg}°–${maxDeg}°).`
        : `Observed torso-to-floor angle (${round(torsoDeg, 1)}°) at ${formatTime(rep.bottomTimeS)} falls outside the active skill revision range (${minDeg}°–${maxDeg}°).`,
      actionable_feedback: meets
        ? criterion.supported_cues.meets
        : criterion.supported_cues.does_not_meet,
      overlay_references: ['torso_vector'],
    };
  }

  // --- CRITERION: hip_drive ---
  if (criterion.criterion_id === 'hip_drive') {
    const ascentFrames = frames.slice(rep.bottomFrame, Math.min(rep.endFrame + 1, frames.length));
    const earlyAscentIndex = Math.min(
      ascentFrames.length - 1,
      Math.max(1, Math.floor(ascentFrames.length * 0.35))
    );
    const earlyFrame = ascentFrames[earlyAscentIndex] ?? bottomFrame;
    const minAscentConf = Math.min(
      bottomCheck.minConfidence,
      weakestLandmarkConfidence(earlyFrame, ['hip', 'shoulder']).minConfidence
    );

    if (ascentFrames.length < 3 || minAscentConf < policy.reliable_min) {
      return {
        ...baseFinding,
        status: 'CANNOT_ASSESS',
        deterministic_status: 'CANNOT_ASSESS',
        evidence: {
          timestamp_s: round(rep.bottomTimeS, 2),
          frame: rep.bottomFrame,
          observations: [
            `Ascent hip/shoulder tracking confidence (${round(minAscentConf, 2)}) or frame coverage (${ascentFrames.length} frames) is below the configured reliability gate.`,
          ],
          measurements: [],
        },
        confidence: round(minAscentConf, 2),
        uncertainty_reason:
          'Hip drive is a temporal ascent criterion and cannot be reliably assessed when hip or shoulder tracking is weak.',
        explanation: `Cannot assess hip drive out of the bottom for ${rep.repId} because hip/shoulder landmark confidence dropped to ${round(minAscentConf, 2)} during initial ascent.`,
        actionable_feedback: criterion.supported_cues.cannot_assess,
        overlay_references: ['hip_point', 'torso_vector'],
      };
    }

    const bottomTorsoDeg = computeTorsoAngleDeg(bottomFrame);
    const earlyTorsoDeg = computeTorsoAngleDeg(earlyFrame);
    const torsoDropDeg = bottomTorsoDeg - earlyTorsoDeg; // positive => chest pitched forward further during ascent
    const hipRiseNorm = bottomFrame.landmarks.hip.y - earlyFrame.landmarks.hip.y; // positive => hip rose upward

    const maxCollapse = Number(criterion.parameters.max_torso_collapse_deg ?? 12);
    const minRise = Number(criterion.parameters.min_initial_hip_rise_norm ?? 0.015);
    const meets = hipRiseNorm >= minRise && torsoDropDeg <= maxCollapse;
    const status: AssessmentStatus = meets ? 'MEETS_STANDARD' : 'DOES_NOT_MEET_STANDARD';

    const measurements: Measurement[] = [
      {
        name: 'initial_ascent_hip_rise',
        value: round(hipRiseNorm, 4),
        unit: 'norm_frame_height',
        frame: earlyFrame.frameIndex,
        timestamp_s: round(earlyFrame.timestampS, 2),
        confidence: round(minAscentConf, 2),
        method: 'bottom_to_early_ascent_hip_dy',
        observed_or_estimated: 'estimated',
      },
      {
        name: 'initial_ascent_torso_angle_shift',
        value: round(-torsoDropDeg, 1),
        unit: 'deg',
        frame: earlyFrame.frameIndex,
        timestamp_s: round(earlyFrame.timestampS, 2),
        confidence: round(minAscentConf, 2),
        method: 'torso_angle_delta',
        observed_or_estimated: 'estimated',
      },
    ];

    return {
      ...baseFinding,
      status,
      deterministic_status: status,
      evidence: {
        timestamp_s: round(earlyFrame.timestampS, 2),
        frame: earlyFrame.frameIndex,
        observations: [
          `Between ${formatTime(rep.bottomTimeS)} and ${formatTime(earlyFrame.timestampS)}, hip estimate rose ${round(hipRiseNorm * 100, 1)}% of frame height with a ${round(-torsoDropDeg, 1)}° torso angle change.`,
        ],
        measurements,
      },
      confidence: round(minAscentConf, 2),
      uncertainty_reason:
        'Partially inferential criterion derived from 2D side-view hip and torso trajectories.',
      explanation: meets
        ? `Tracked hips drive upward out of the bottom after ${formatTime(rep.bottomTimeS)} while maintaining torso angle stability (${round(-torsoDropDeg, 1)}° shift).`
        : `During early ascent after ${formatTime(rep.bottomTimeS)}, torso inclination pitched forward by ${round(torsoDropDeg, 1)}° relative to hip rise.`,
      actionable_feedback: meets
        ? criterion.supported_cues.meets
        : criterion.supported_cues.does_not_meet,
      overlay_references: ['hip_point', 'torso_vector'],
    };
  }

  // --- CRITERION: feet_flat ---
  if (criterion.criterion_id === 'feet_flat') {
    if (footCroppedFlag || bottomCheck.minConfidence < policy.reliable_min) {
      return {
        ...baseFinding,
        status: 'CANNOT_ASSESS',
        deterministic_status: 'CANNOT_ASSESS',
        evidence: {
          timestamp_s: round(rep.bottomTimeS, 2),
          frame: rep.bottomFrame,
          observations: [
            footCroppedFlag
              ? `Full foot is not visible (${footCroppedFlag.message}).`
              : `Foot landmark (${bottomCheck.weakestName}) visibility (${bottomCheck.minConfidence.toFixed(2)}) is below configured gate (${policy.reliable_min.toFixed(2)}).`,
          ],
          measurements: [],
        },
        confidence: bottomCheck.minConfidence,
        uncertainty_reason: 'Heel, forefoot, and floor contact line must all be visible to assess flat feet.',
        explanation:
          'Cannot assess foot flatness because the full foot and floor contact proxy are cropped or below confidence threshold.',
        actionable_feedback: criterion.supported_cues.cannot_assess,
        overlay_references: ['foot_contact_line'],
      };
    }

    const startFrame = frames[rep.startFrame] ?? bottomFrame;
    const baselineHeelY = startFrame.landmarks.heel.y;
    const baselineToeY = startFrame.landmarks.footIndex.y;
    let maxLiftNorm = 0;
    let liftFrame = bottomFrame;

    for (const f of repFrames) {
      const heelLift = Math.max(0, baselineHeelY - f.landmarks.heel.y);
      const toeLift = Math.max(0, baselineToeY - f.landmarks.footIndex.y);
      const lift = Math.max(heelLift, toeLift);
      if (lift > maxLiftNorm) {
        maxLiftNorm = lift;
        liftFrame = f;
      }
    }

    const maxAllowedLift = Number(criterion.parameters.max_heel_lift_norm ?? 0.018);
    const meets = maxLiftNorm <= maxAllowedLift;
    const status: AssessmentStatus = meets ? 'MEETS_STANDARD' : 'DOES_NOT_MEET_STANDARD';

    return {
      ...baseFinding,
      status,
      deterministic_status: status,
      evidence: {
        timestamp_s: round(liftFrame.timestampS, 2),
        frame: liftFrame.frameIndex,
        observations: [
          `Maximum vertical heel/forefoot vertical shift across ${rep.repId}: ${round(maxLiftNorm * videoH, 1)} px (${round(maxLiftNorm, 4)} norm frame height).`,
        ],
        measurements: [
          {
            name: 'max_foot_vertical_lift',
            value: round(maxLiftNorm, 4),
            unit: 'norm_frame_height',
            frame: liftFrame.frameIndex,
            timestamp_s: round(liftFrame.timestampS, 2),
            confidence: bottomCheck.minConfidence,
            method: 'heel_toe_baseline_dy',
            observed_or_estimated: 'estimated',
          },
        ],
      },
      confidence: bottomCheck.minConfidence,
      uncertainty_reason: null,
      explanation: meets
        ? `Tracked heel and forefoot landmarks remain planted near the floor baseline throughout ${rep.repId}.`
        : `Observed vertical heel or forefoot lift of ${round(maxLiftNorm * videoH, 1)} px near ${formatTime(liftFrame.timestampS)}.`,
      actionable_feedback: meets
        ? criterion.supported_cues.meets
        : criterion.supported_cues.does_not_meet,
      overlay_references: ['foot_contact_line'],
    };
  }

  // --- CRITERION: eye_gaze ---
  if (criterion.criterion_id === 'eye_gaze') {
    const minFaceConf = Number(criterion.parameters.min_face_landmark_confidence ?? 0.88);
    const minResH = Number(criterion.parameters.min_video_height_px ?? 1080);
    const lowFaceFlag = observations.qualityFlags.find((f) => f.code === 'LOW_FACE_RESOLUTION');

    if (lowFaceFlag || videoH < minResH || bottomCheck.minConfidence < minFaceConf) {
      return {
        ...baseFinding,
        status: 'CANNOT_ASSESS',
        deterministic_status: 'CANNOT_ASSESS',
        evidence: {
          timestamp_s: round(rep.bottomTimeS, 2),
          frame: rep.bottomFrame,
          observations: [
            `Face/eye direction fidelity is insufficient in ordinary full-body footage (resolution ${videoW}x${videoH}, ear/eye confidence ${bottomCheck.minConfidence.toFixed(2)}).`,
          ],
          measurements: [],
        },
        confidence: bottomCheck.minConfidence,
        uncertainty_reason:
          'Eye gaze requires clear face/eye direction at adequate resolution and cannot be guessed from full-body pose landmarks.',
        explanation:
          'Cannot assess eye gaze because pupil/eye direction is not reliably resolvable in full-body side-view video.',
        actionable_feedback: criterion.supported_cues.cannot_assess,
        overlay_references: [],
      };
    }

    const headPitchDy = bottomFrame.landmarks.eye.y - bottomFrame.landmarks.ear.y;
    const meets = headPitchDy >= -0.015;
    const status: AssessmentStatus = meets ? 'MEETS_STANDARD' : 'DOES_NOT_MEET_STANDARD';
    return {
      ...baseFinding,
      status,
      deterministic_status: status,
      evidence: {
        timestamp_s: round(rep.bottomTimeS, 2),
        frame: rep.bottomFrame,
        observations: [
          `High-resolution head pitch proxy (eye vs ear y-offset: ${round(headPitchDy, 4)} norm) recorded at ${formatTime(rep.bottomTimeS)}.`,
        ],
        measurements: [
          {
            name: 'eye_to_ear_vertical_offset',
            value: round(headPitchDy, 4),
            unit: 'norm_frame_height',
            frame: rep.bottomFrame,
            timestamp_s: round(rep.bottomTimeS, 2),
            confidence: bottomCheck.minConfidence,
            method: 'eye_ear_pitch_proxy',
            observed_or_estimated: 'estimated',
          },
        ],
      },
      confidence: bottomCheck.minConfidence,
      uncertainty_reason: 'Derived from head-pitch proxy rather than direct iris tracking.',
      explanation: meets
        ? `Head alignment at ${formatTime(rep.bottomTimeS)} indicates a neutral-to-low gaze orientation.`
        : `Head alignment at ${formatTime(rep.bottomTimeS)} appears tilted upward relative to torso inclination.`,
      actionable_feedback: meets
        ? criterion.supported_cues.meets
        : criterion.supported_cues.does_not_meet,
      overlay_references: [],
    };
  }

  // Fallback for unknown/custom criterion added in skill file without matching evaluator
  return {
    ...baseFinding,
    status: 'CANNOT_ASSESS',
    deterministic_status: 'CANNOT_ASSESS',
    evidence: {
      timestamp_s: round(rep.bottomTimeS, 2),
      frame: rep.bottomFrame,
      observations: [
        `Criterion "${criterion.criterion_id}" has no registered deterministic evaluator in the runtime engine.`,
      ],
      measurements: [],
    },
    confidence: 0,
    uncertainty_reason: 'Missing deterministic rule handler; engine will not improvise a requirement.',
    explanation: `Cannot assess ${criterion.criterion_name} because no deterministic geometry evaluator is configured for criterion ID "${criterion.criterion_id}".`,
    actionable_feedback: criterion.supported_cues.cannot_assess,
    overlay_references: [],
  };
}

export function evaluateSquatObservations(
  analysisId: string,
  observations: PipelineObservations,
  skill: SkillDefinition
): { ok: true; report: AnalysisReport } | { ok: false; errorCode: string; errorMessage: string } {
  const blockingFlag = observations.qualityFlags.find((f) => f.severity === 'blocking');
  if (blockingFlag) {
    return {
      ok: false,
      errorCode: blockingFlag.code,
      errorMessage: blockingFlag.message,
    };
  }

  if (observations.frames.length === 0) {
    return {
      ok: false,
      errorCode: 'NO_PERSON_DETECTED',
      errorMessage:
        'No person was reliably detected in the uploaded video. Record one lifter from a clear side angle with good lighting.',
    };
  }

  if (observations.repetitions.length === 0) {
    return {
      ok: false,
      errorCode: 'NO_COMPLETE_REP',
      errorMessage:
        'No complete descent-and-ascent squat repetition was detected. Ensure the clip begins and ends standing upright with at least one full squat.',
    };
  }

  const enabledCriteria = skill.criteria.filter((c) => c.enabled);
  let meets = 0;
  let doesNotMeet = 0;
  let cannotAssess = 0;

  const repReports: RepetitionReport[] = observations.repetitions.map((rep) => {
    const findings = enabledCriteria.map((criterion) =>
      evaluateCriterionForRep(analysisId, rep, criterion, observations, skill)
    );

    for (const f of findings) {
      if (f.status === 'MEETS_STANDARD') meets += 1;
      else if (f.status === 'DOES_NOT_MEET_STANDARD') doesNotMeet += 1;
      else cannotAssess += 1;
    }

    return {
      rep_id: rep.repId,
      start_time_s: round(rep.startTimeS, 2),
      bottom_time_s: round(rep.bottomTimeS, 2),
      end_time_s: round(rep.endTimeS, 2),
      detection_confidence: round(rep.detectionConfidence, 2),
      findings,
    };
  });

  // Determine highest-confidence priority focus (AI Spec §8)
  const allFindings = repReports.flatMap((r) => r.findings);
  const failedFindings = allFindings
    .filter((f) => f.status === 'DOES_NOT_MEET_STANDARD')
    .sort((a, b) => b.confidence - a.confidence);
  const occludedFindings = allFindings.filter(
    (f) =>
      f.status === 'CANNOT_ASSESS' &&
      !['stance_width', 'toe_angle', 'knees_track_feet', 'eye_gaze'].includes(f.criterion_id)
  );

  let priorityFocus =
    'All assessable side-view criteria met the supplied reference across detected repetitions.';
  if (failedFindings.length > 0) {
    const top = failedFindings[0];
    priorityFocus = `${top.criterion_name} (${top.repetition_id} at ${formatTime(top.evidence.timestamp_s)}): ${top.actionable_feedback}`;
  } else if (occludedFindings.length > 0) {
    const top = occludedFindings[0];
    priorityFocus = `Improve camera framing for ${top.criterion_name} (${top.repetition_id}): ${top.actionable_feedback}`;
  }

  const qualityWarnings = observations.qualityFlags.map((f) =>
    f.timestampS !== null ? `[${formatTime(f.timestampS)}] ${f.message}` : f.message
  );

  const limitations = [
    skill.disclaimer,
    'Measurements are reported in uncalibrated normalized frame/foot units and pixel space; no real-world centimetre conversion is claimed without camera calibration.',
    'Stance width, toe angle, and knees-tracking-feet require a frontal or oblique camera perspective and default to Cannot assess on side-view clips.',
    `Confidence gates (reliable >= ${skill.confidence_policy.reliable_min}, estimated >= ${skill.confidence_policy.estimated_min}) are prototype application settings, not thresholds from the reference document.`,
  ];

  const verificationChecks = [
    {
      check: 'Complete repetitions segmented',
      passed: repReports.length > 0,
      detail: `${repReports.length} complete rep(s) evaluated; ${observations.incompleteReps.length} incomplete rep(s) excluded from totals.`,
    },
    {
      check: 'Every finding has allowed status & reference citation',
      passed: allFindings.every(
        (f) =>
          ['MEETS_STANDARD', 'DOES_NOT_MEET_STANDARD', 'CANNOT_ASSESS'].includes(f.status) &&
          f.source_reference.length > 0
      ),
      detail: `${allFindings.length} criterion findings verified against skill v${skill.version}.`,
    },
    {
      check: 'Frontal-only criteria gated to Cannot assess',
      passed: allFindings
        .filter((f) => ['stance_width', 'toe_angle', 'knees_track_feet'].includes(f.criterion_id))
        .every((f) => f.status === 'CANNOT_ASSESS'),
      detail: 'Side-view observability constraints strictly enforced.',
    },
    {
      check: 'No uncalibrated centimetre claims or universal score',
      passed: allFindings.every((f) =>
        f.evidence.measurements.every((m) => m.unit !== 'cm' && m.unit !== 'mm')
      ),
      detail: 'All geometric observations remain in normalized or pixel units.',
    },
  ];

  const rawReport: AnalysisReport = {
    analysis_id: analysisId,
    skill_id: skill.skill_id,
    skill_version: skill.version,
    assessment_disclaimer: skill.disclaimer,
    summary: {
      reps_detected: repReports.length,
      incomplete_reps_excluded: observations.incompleteReps.length,
      meets,
      does_not_meet: doesNotMeet,
      cannot_assess: cannotAssess,
      priority_focus: priorityFocus,
    },
    repetitions: repReports,
    quality_warnings: qualityWarnings,
    limitations,
    narrative_grounding: {
      provider: 'deterministic_only',
      model: null,
      consistency_verified: true,
      conflict_notes: [],
    },
    verification_checks: verificationChecks,
  };

  const validated = AnalysisReportSchema.safeParse(rawReport);
  if (!validated.success) {
    return {
      ok: false,
      errorCode: 'SCHEMA_VALIDATION_ERROR',
      errorMessage: `Output schema validation failed: ${validated.error.issues.map((i) => i.message).join('; ')}`,
    };
  }

  return { ok: true, report: validated.data };
}

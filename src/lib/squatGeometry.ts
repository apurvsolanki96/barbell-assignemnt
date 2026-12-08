import type {
  FrameLandmarks,
  PipelineObservations,
  Point2D,
  QualityFlag,
  RepSegment,
} from '../types/assessment.ts';

function smoothSeries(values: number[], windowRadius = 2): number[] {
  return values.map((_, idx) => {
    let sum = 0;
    let count = 0;
    for (let offset = -windowRadius; offset <= windowRadius; offset++) {
      const target = idx + offset;
      if (target >= 0 && target < values.length) {
        sum += values[target];
        count += 1;
      }
    }
    return count > 0 ? sum / count : values[idx];
  });
}

function smoothPointTrack(frames: FrameLandmarks[], key: keyof FrameLandmarks['landmarks']): Point2D[] {
  const xs = smoothSeries(frames.map((f) => f.landmarks[key].x), 1);
  const ys = smoothSeries(frames.map((f) => f.landmarks[key].y), 1);
  return frames.map((f, i) => ({
    ...f.landmarks[key],
    x: xs[i],
    y: ys[i],
  }));
}

export function smoothTrustedTracks(frames: FrameLandmarks[]): FrameLandmarks[] {
  if (frames.length < 3) return frames;
  const keys: Array<keyof FrameLandmarks['landmarks']> = [
    'shoulder',
    'hip',
    'knee',
    'ankle',
    'heel',
    'footIndex',
    'ear',
    'eye',
    'wrist',
  ];

  const smoothedMap = Object.fromEntries(
    keys.map((k) => [k, smoothPointTrack(frames, k)])
  ) as Record<keyof FrameLandmarks['landmarks'], Point2D[]>;

  // Smooth bar track only across contiguous trusted frames
  const smoothedBarX = [...frames.map((f) => f.bar.x)];
  const smoothedBarY = [...frames.map((f) => f.bar.y)];
  for (let i = 1; i < frames.length - 1; i++) {
    if (
      frames[i - 1].bar.confidence >= 0.55 &&
      frames[i].bar.confidence >= 0.55 &&
      frames[i + 1].bar.confidence >= 0.55
    ) {
      smoothedBarX[i] = (frames[i - 1].bar.x + frames[i].bar.x + frames[i + 1].bar.x) / 3;
      smoothedBarY[i] = (frames[i - 1].bar.y + frames[i].bar.y + frames[i + 1].bar.y) / 3;
    }
  }

  return frames.map((frame, i) => ({
    ...frame,
    landmarks: {
      shoulder: smoothedMap.shoulder[i],
      hip: smoothedMap.hip[i],
      knee: smoothedMap.knee[i],
      ankle: smoothedMap.ankle[i],
      heel: smoothedMap.heel[i],
      footIndex: smoothedMap.footIndex[i],
      ear: smoothedMap.ear[i],
      eye: smoothedMap.eye[i],
      wrist: smoothedMap.wrist[i],
    },
    bar: {
      ...frame.bar,
      x: smoothedBarX[i],
      y: smoothedBarY[i],
    },
  }));
}

/**
 * Segments complete barbell squat repetitions from smoothed hip vertical trajectory.
 * In image coordinates, y increases downward (standing = lower y, bottom of squat = higher y).
 */
export function segmentSquatRepetitions(frames: FrameLandmarks[]): {
  completeReps: RepSegment[];
  incompleteReps: RepSegment[];
} {
  if (frames.length < 8) {
    return { completeReps: [], incompleteReps: [] };
  }

  const hipY = smoothSeries(
    frames.map((f) => f.landmarks.hip.y),
    2
  );
  const sortedY = [...hipY].sort((a, b) => a - b);
  // Standing baseline = 20th percentile (lower y = higher on screen = standing).
  // Deepest point = 2nd-deepest smoothed frame so a single squat in a long clip
  // (where bottom frames are <8% of total duration) is never discarded by a 92nd percentile cutoff.
  const standingY = sortedY[Math.floor(sortedY.length * 0.2)];
  const deepestY = sortedY[Math.max(0, sortedY.length - 2)];
  const totalExcursion = deepestY - standingY;

  // Require meaningful vertical hip displacement (at least 5.5% of frame height)
  if (totalExcursion < 0.055) {
    return { completeReps: [], incompleteReps: [] };
  }

  const enterThreshold = standingY + totalExcursion * 0.22;
  const peakThreshold = standingY + totalExcursion * 0.50;
  const exitThreshold = standingY + totalExcursion * 0.25;

  const completeReps: RepSegment[] = [];
  const incompleteReps: RepSegment[] = [];

  let inRep = false;
  let startIdx = 0;
  let bottomIdx = 0;
  let maxY = -Infinity;
  let repCounter = 0;

  for (let i = 0; i < frames.length; i++) {
    const y = hipY[i];
    if (!inRep) {
      if (y > enterThreshold) {
        inRep = true;
        // Walk backwards slightly to capture true descent initiation
        startIdx = i;
        while (startIdx > 0 && hipY[startIdx] > standingY + totalExcursion * 0.08) {
          startIdx -= 1;
        }
        bottomIdx = i;
        maxY = y;
      }
    } else {
      if (y > maxY) {
        maxY = y;
        bottomIdx = i;
      }
      if (y <= exitThreshold) {
        const endIdx = i;
        const durationS = frames[endIdx].timestampS - frames[startIdx].timestampS;
        if (maxY >= peakThreshold && durationS >= 0.55) {
          const startedAtBoundary = startIdx === 0 && hipY[0] > standingY + totalExcursion * 0.35;
          repCounter += 1;
          const segment: RepSegment = {
            repId: `rep_${repCounter}`,
            repNumber: repCounter,
            startFrame: startIdx,
            bottomFrame: bottomIdx,
            endFrame: endIdx,
            startTimeS: frames[startIdx].timestampS,
            bottomTimeS: frames[bottomIdx].timestampS,
            endTimeS: frames[endIdx].timestampS,
            detectionConfidence: Number(
              Math.min(0.98, 0.7 + Math.min(0.28, (maxY - standingY) * 1.1)).toFixed(2)
            ),
            isComplete: !startedAtBoundary,
          };
          if (startedAtBoundary) {
            incompleteReps.push(segment);
          } else {
            completeReps.push(segment);
          }
        }
        inRep = false;
        maxY = -Infinity;
      }
    }
  }

  // Handle clip ending mid-repetition (AI Spec §9: exclude incomplete reps from totals)
  if (inRep && maxY >= peakThreshold) {
    repCounter += 1;
    incompleteReps.push({
      repId: `rep_incomplete_${repCounter}`,
      repNumber: repCounter,
      startFrame: startIdx,
      bottomFrame: bottomIdx,
      endFrame: frames.length - 1,
      startTimeS: frames[startIdx].timestampS,
      bottomTimeS: frames[bottomIdx].timestampS,
      endTimeS: frames[frames.length - 1].timestampS,
      detectionConfidence: 0.55,
      isComplete: false,
    });
  }

  // Re-index complete reps cleanly as rep_1, rep_2, ...
  const normalizedComplete = completeReps.map((rep, idx) => ({
    ...rep,
    repId: `rep_${idx + 1}`,
    repNumber: idx + 1,
  }));

  return { completeReps: normalizedComplete, incompleteReps };
}

export function deriveQualityFlagsAndTelemetry(
  frames: FrameLandmarks[],
  completeReps: RepSegment[],
  incompleteReps: RepSegment[],
  videoHeight: number,
  sideViewScore: number,
  cameraStabilityScore: number,
  processingTimeMs: number
): {
  qualityFlags: QualityFlag[];
  telemetrySummary: PipelineObservations['telemetrySummary'];
} {
  const flags: QualityFlag[] = [];

  if (frames.length === 0) {
    flags.push({
      code: 'NO_PERSON_DETECTED',
      severity: 'blocking',
      timestampS: null,
      message: 'No lifter was detected in the video frames. Film one athlete with clear contrast.',
    });
  }

  // Require sustained multi-person presence (>=15% of frames, min 4 frames) so single-frame
  // background noise or equipment shadows never falsely block a valid single-lifter video.
  const multiPersonFrames = frames.filter((f) => f.personCount > 1);
  if (multiPersonFrames.length >= Math.max(4, Math.ceil(frames.length * 0.15))) {
    flags.push({
      code: 'MULTIPLE_PEOPLE',
      severity: 'blocking',
      timestampS: multiPersonFrames[0].timestampS,
      message:
        'Multiple people were detected in frame. Record a clip with a single athlete so the system never guesses who to evaluate.',
    });
  }

  if (sideViewScore < 0.65) {
    flags.push({
      code: 'NON_SIDE_VIEW',
      severity: 'warning',
      timestampS: null,
      message: `Camera angle appears oblique or frontal (side-view score ${sideViewScore.toFixed(2)}). Side-view geometric criteria are gated.`,
    });
  }

  if (cameraStabilityScore < 0.7) {
    flags.push({
      code: 'CAMERA_MOTION',
      severity: 'warning',
      timestampS: null,
      message: 'Noticeable camera movement detected; floor and midfoot baselines may drift.',
    });
  }

  // Require persistent cropped/obscured foot evidence (>=15% of frames, min 3 frames)
  // rather than a single momentary visibility flicker.
  const croppedFootFrames = frames.filter(
    (f) =>
      f.landmarks.heel.y > 0.985 ||
      f.landmarks.footIndex.y > 0.985 ||
      f.landmarks.heel.visibility < 0.42 ||
      f.landmarks.footIndex.visibility < 0.42
  );
  if (croppedFootFrames.length >= Math.max(3, Math.ceil(frames.length * 0.15))) {
    flags.push({
      code: 'CROPPED_FOOT',
      severity: 'warning',
      timestampS: croppedFootFrames[0].timestampS,
      message: 'Foot landmarks near frame boundary or obscured; midfoot and flat-foot criteria will be gated.',
    });
  }

  // Check bottom-frame hip/knee occlusion
  for (const rep of completeReps) {
    const bf = frames[rep.bottomFrame];
    if (bf && bf.landmarks.hip.visibility < 0.75) {
      flags.push({
        code: 'OCCLUDED_HIP',
        severity: 'warning',
        timestampS: bf.timestampS,
        message: `Hip landmark visibility dropped to ${bf.landmarks.hip.visibility.toFixed(2)} at ${rep.repId} bottom (${bf.timestampS.toFixed(2)}s).`,
      });
    }
    if (bf && bf.landmarks.knee.visibility < 0.75) {
      flags.push({
        code: 'OCCLUDED_KNEE',
        severity: 'warning',
        timestampS: bf.timestampS,
        message: `Knee/patella landmark visibility dropped to ${bf.landmarks.knee.visibility.toFixed(2)} at ${rep.repId} bottom (${bf.timestampS.toFixed(2)}s).`,
      });
    }
  }

  if (incompleteReps.length > 0) {
    flags.push({
      code: 'INCOMPLETE_REP_EXCLUDED',
      severity: 'info',
      timestampS: incompleteReps[0].startTimeS,
      message: `${incompleteReps.length} partial repetition(s) started or ended outside the clip and were excluded from pass/fail totals.`,
    });
  }

  if (videoHeight < 1080) {
    flags.push({
      code: 'LOW_FACE_RESOLUTION',
      severity: 'info',
      timestampS: null,
      message: 'Full-body resolution does not resolve eye gaze reliably; eye gaze defaults to Cannot assess.',
    });
  }

  const poseConfs = frames.map(
    (f) =>
      (f.landmarks.shoulder.visibility +
        f.landmarks.hip.visibility +
        f.landmarks.knee.visibility +
        f.landmarks.ankle.visibility) /
      4
  );
  const meanPoseConfidence =
    poseConfs.length > 0 ? poseConfs.reduce((a, b) => a + b, 0) / poseConfs.length : 0;

  const minReqConf =
    frames.length > 0
      ? Math.min(
          ...frames.map((f) =>
            Math.min(f.landmarks.hip.visibility, f.landmarks.knee.visibility)
          )
        )
      : 0;

  const validBarFrames = frames.filter((f) => f.bar.method !== 'unavailable' && f.bar.confidence >= 0.65);
  const barTrackContinuity = frames.length > 0 ? validBarFrames.length / frames.length : 0;
  const meanBarConfidence =
    frames.length > 0 ? frames.reduce((acc, f) => acc + f.bar.confidence, 0) / frames.length : 0;

  if (barTrackContinuity < 0.65 && frames.length > 0) {
    flags.push({
      code: 'LOW_BAR_CONFIDENCE',
      severity: 'warning',
      timestampS: null,
      message: `Barbell track continuity was ${Math.round(barTrackContinuity * 100)}%; bar-over-midfoot criteria fall back to Cannot assess rather than inferring from shoulders.`,
    });
  }

  return {
    qualityFlags: flags,
    telemetrySummary: {
      meanPoseConfidence: Number(meanPoseConfidence.toFixed(2)),
      minRequiredLandmarkConfidence: Number(minReqConf.toFixed(2)),
      meanBarConfidence: Number(meanBarConfidence.toFixed(2)),
      barTrackContinuity: Number(barTrackContinuity.toFixed(2)),
      processingTimeMs: Math.round(processingTimeMs),
    },
  };
}

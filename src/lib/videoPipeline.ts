import { FilesetResolver, PoseLandmarker, type NormalizedLandmark } from '@mediapipe/tasks-vision';
import type {
  BarObservation,
  FrameLandmarks,
  PipelineObservations,
  Point2D,
} from '../types/assessment.ts';
import {
  deriveQualityFlagsAndTelemetry,
  segmentSquatRepetitions,
  smoothTrustedTracks,
} from './squatGeometry.ts';

export const REFERENCE_SQUAT_VIDEO_URL =
  '/assets/aistudio/gemini_generated_video_fd877228_16a54a0b.mp4';

export const VIDEO_LIMITS = {
  maxSizeBytes: 200 * 1024 * 1024, // 200 MB limit
  maxDurationS: 60, // 60 seconds limit
  allowedMimeTypes: ['video/mp4', 'video/quicktime'],
  allowedExtensions: ['.mp4', '.mov'],
};

// Explicit 5-state processing lifecycle (PRD FR-01 to FR-05)
export type ProcessingStage = 'validating' | 'uploading' | 'processing' | 'completed' | 'failed';

export interface PipelineProgress {
  stage: ProcessingStage;
  percent: number;
  detail: string;
}

let cachedLandmarker: PoseLandmarker | null = null;
let cachedDelegate: 'GPU' | 'CPU' | null = null;

async function createLandmarkerWithDelegate(
  wasmBasePath: string,
  modelAssetPath: string,
  delegate: 'GPU' | 'CPU'
): Promise<PoseLandmarker> {
  const vision = await FilesetResolver.forVisionTasks(wasmBasePath);
  return PoseLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath,
      delegate,
    },
    runningMode: 'IMAGE',
    numPoses: 2,
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
}

async function getPoseLandmarker(forceCpu = false): Promise<PoseLandmarker> {
  if (cachedLandmarker && (!forceCpu || cachedDelegate === 'CPU')) {
    return cachedLandmarker;
  }

  if (cachedLandmarker && forceCpu) {
    try {
      cachedLandmarker.close();
    } catch {
      // Ignore cleanup errors
    }
    cachedLandmarker = null;
    cachedDelegate = null;
  }

  const wasmSources = [
    '/mediapipe-wasm',
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm',
  ];
  const modelSources = [
    '/api/mediapipe/pose_landmarker.task',
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
    'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  ];
  const delegates: Array<'GPU' | 'CPU'> = forceCpu ? ['CPU'] : ['GPU', 'CPU'];

  let lastError: unknown = null;
  for (const wasmBase of wasmSources) {
    for (const modelPath of modelSources) {
      for (const delegate of delegates) {
        try {
          cachedLandmarker = await createLandmarkerWithDelegate(wasmBase, modelPath, delegate);
          cachedDelegate = delegate;
          return cachedLandmarker;
        } catch (err) {
          lastError = err;
          console.warn(`PoseLandmarker init failed (${wasmBase}, ${delegate}):`, err);
        }
      }
    }
  }

  throw new Error(
    `Could not initialize MediaPipe Pose Landmarker: ${
      lastError instanceof Error ? lastError.message : 'WASM or model failed to load'
    }`
  );
}

export function validateVideoFile(file: File): { ok: true } | { ok: false; error: string } {
  const lower = file.name.toLowerCase();
  const hasValidExt = VIDEO_LIMITS.allowedExtensions.some((ext) => lower.endsWith(ext));
  const mime = (file.type || '').toLowerCase();
  const hasValidMime =
    mime === '' || VIDEO_LIMITS.allowedMimeTypes.includes(mime) || mime === 'application/octet-stream';

  if (!hasValidExt) {
    return {
      ok: false,
      error: `Unsupported file format "${file.name}". Please upload an MP4 or MOV video file (max 60s, 200 MB).`,
    };
  }
  if (!hasValidMime) {
    return {
      ok: false,
      error: `Unsupported MIME type "${file.type}". Please export the clip as standard H.264 MP4 or QuickTime MOV.`,
    };
  }
  if (file.size === 0) {
    return {
      ok: false,
      error: 'Selected video file is empty (0 bytes). Choose a valid MP4 or MOV recording.',
    };
  }
  if (file.size > VIDEO_LIMITS.maxSizeBytes) {
    return {
      ok: false,
      error: `File size (${(file.size / (1024 * 1024)).toFixed(1)} MB) exceeds the 200 MB limit. Trim or compress the clip and try again.`,
    };
  }
  return { ok: true };
}

/**
 * Safely seeks an HTMLVideoElement to targetTime without deadlocking on frame 0
 * or when a browser codec skips a redundant seeked event.
 */
async function seekVideoFrame(video: HTMLVideoElement, targetTime: number): Promise<void> {
  const maxSeek = Math.max(
    0,
    (Number.isFinite(video.duration) ? video.duration : targetTime) - 0.02
  );
  const clamped = Math.max(0, Math.min(maxSeek, targetTime));

  if (Math.abs(video.currentTime - clamped) < 0.004 && video.readyState >= 2) {
    return;
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeEventListener('seeked', done);
      video.removeEventListener('timeupdate', onTimeUpdate);
      resolve();
    };
    const onTimeUpdate = () => {
      if (Math.abs(video.currentTime - clamped) < 0.04 && video.readyState >= 2) {
        done();
      }
    };
    const timer = window.setTimeout(done, 1500);
    video.addEventListener('seeked', done, { once: true });
    video.addEventListener('timeupdate', onTimeUpdate);
    try {
      video.currentTime = clamped;
    } catch {
      done();
    }
  });
}

/**
 * Barbell sleeve / plate center detector operating on frame pixel data near the
 * shoulder-wrist corridor with an explicit confidence gate. Never substitutes
 * shoulder coordinates when visual barbell evidence is weak.
 */
function detectBarbellInFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  shoulder: Point2D,
  wrist: Point2D,
  prevBar: BarObservation | null
): BarObservation {
  const anchorX =
    prevBar && prevBar.confidence > 0.65 ? prevBar.x * 0.55 + shoulder.x * 0.45 : shoulder.x;
  const anchorY =
    prevBar && prevBar.confidence > 0.65 ? prevBar.y * 0.55 + shoulder.y * 0.45 : shoulder.y;

  const roiRadiusPx = Math.max(28, Math.round(Math.min(width, height) * 0.15));
  const rx0 = Math.max(0, Math.round(anchorX * width - roiRadiusPx));
  const ry0 = Math.max(0, Math.round(anchorY * height - roiRadiusPx));
  const rx1 = Math.min(width, Math.round(anchorX * width + roiRadiusPx));
  const ry1 = Math.min(height, Math.round(anchorY * height + roiRadiusPx));
  const rw = rx1 - rx0;
  const rh = ry1 - ry0;

  if (rw < 16 || rh < 16) {
    return { x: anchorX, y: anchorY, confidence: 0, method: 'unavailable', source: 'unavailable' };
  }

  const imgData = ctx.getImageData(rx0, ry0, rw, rh).data;
  const lum = new Float32Array(rw * rh);
  for (let i = 0; i < rw * rh; i++) {
    const p = i * 4;
    lum[i] = 0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2];
  }

  const step = 3;
  const plateRingR = Math.max(8, Math.round(Math.min(rw, rh) * 0.23));
  let bestScore = 0;
  let bestX = anchorX;
  let bestY = anchorY;

  for (let cy = plateRingR; cy < rh - plateRingR; cy += step) {
    for (let cx = plateRingR; cx < rw - plateRingR; cx += step) {
      let centerSum = 0;
      let centerCount = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          centerSum += lum[(cy + dy) * rw + (cx + dx)];
          centerCount += 1;
        }
      }
      const centerLum = centerSum / centerCount;

      let ringSum = 0;
      let ringSamples = 0;
      let darkRingCount = 0;

      for (let a = 0; a < 12; a++) {
        const theta = (a / 12) * Math.PI * 2;
        const px = Math.round(cx + Math.cos(theta) * plateRingR);
        const py = Math.round(cy + Math.sin(theta) * plateRingR);
        if (px >= 0 && px < rw && py >= 0 && py < rh) {
          const val = lum[py * rw + px];
          ringSum += val;
          ringSamples += 1;
          if (val < 95) darkRingCount += 1;
        }
      }

      if (ringSamples < 8) continue;
      const ringMean = ringSum / ringSamples;
      const darkRingRatio = darkRingCount / ringSamples;
      const sleeveContrast = Math.max(0, (centerLum - ringMean) / 130);
      const radialScore = darkRingRatio * 0.65 + Math.min(1, sleeveContrast) * 0.6;

      const normX = (rx0 + cx) / width;
      const normY = (ry0 + cy) / height;
      const distFromAnchor = Math.hypot(normX - anchorX, normY - anchorY);
      const wristDist = Math.hypot(normX - wrist.x, normY - wrist.y);
      const proximityWeight =
        Math.max(0.45, 1 - distFromAnchor * 3.0) * (wristDist < 0.2 ? 1.1 : 0.92);

      const totalScore = radialScore * proximityWeight;
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestX = normX;
        bestY = normY;
      }
    }
  }

  const confidence = Number(Math.max(0, Math.min(0.95, (bestScore - 0.22) * 1.15)).toFixed(2));
  if (confidence < 0.4) {
    return {
      x: bestX,
      y: bestY,
      confidence,
      method: 'unavailable',
      source: 'unavailable',
    };
  }

  return {
    x: Number(bestX.toFixed(4)),
    y: Number(bestY.toFixed(4)),
    radiusNorm: Number((plateRingR / Math.min(width, height)).toFixed(4)),
    confidence,
    method: bestScore > 0.7 ? 'plate_circle_tracker' : 'sleeve_contrast_tracker',
    source: confidence >= 0.75 ? 'observed' : 'estimated',
  };
}

function toPoint(lm: NormalizedLandmark | undefined): Point2D {
  if (!lm) {
    return { x: 0.5, y: 0.5, visibility: 0, source: 'estimated' };
  }
  const vis = typeof lm.visibility === 'number' ? lm.visibility : 0.5;
  return {
    x: Number(lm.x.toFixed(4)),
    y: Number(lm.y.toFixed(4)),
    visibility: Number(Math.max(0, Math.min(1, vis)).toFixed(2)),
    source: vis >= 0.7 ? 'observed' : 'estimated',
  };
}

function isCredibleLifterPose(lms: NormalizedLandmark[]): boolean {
  const coreIndices = [11, 12, 23, 24, 25, 26];
  const visVals = coreIndices.map((idx) => lms[idx]?.visibility ?? 0);
  const meanVis = visVals.reduce((a, b) => a + b, 0) / visVals.length;
  const ys = [11, 12, 23, 24, 25, 26, 27, 28]
    .map((idx) => lms[idx]?.y)
    .filter((v): v is number => typeof v === 'number');
  const verticalSpan = ys.length >= 2 ? Math.max(...ys) - Math.min(...ys) : 0;
  return meanVis >= 0.52 && verticalSpan >= 0.2;
}

function pickPrimaryLifterPose(
  poses: NormalizedLandmark[][],
  prevHip: { x: number; y: number } | null
): NormalizedLandmark[] {
  if (poses.length === 1) return poses[0];

  let bestPose = poses[0];
  let bestScore = -Infinity;

  for (const lms of poses) {
    const ys = [11, 12, 23, 24, 25, 26, 27, 28]
      .map((idx) => lms[idx]?.y)
      .filter((v): v is number => typeof v === 'number');
    const span = ys.length >= 2 ? Math.max(...ys) - Math.min(...ys) : 0;
    const meanVis =
      [11, 12, 23, 24, 25, 26].reduce((acc, idx) => acc + (lms[idx]?.visibility ?? 0), 0) / 6;
    const hipX = ((lms[23]?.x ?? 0.5) + (lms[24]?.x ?? 0.5)) / 2;
    const hipY = ((lms[23]?.y ?? 0.5) + (lms[24]?.y ?? 0.5)) / 2;
    const continuityPenalty = prevHip ? Math.hypot(hipX - prevHip.x, hipY - prevHip.y) * 0.8 : 0;
    const score = span * 1.4 + meanVis - continuityPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestPose = lms;
    }
  }
  return bestPose;
}

function selectNearSideLandmarks(
  lms: NormalizedLandmark[],
  aspectRatio: number
): {
  facing: 'left' | 'right' | 'ambiguous';
  sideViewScore: number;
  landmarks: FrameLandmarks['landmarks'];
} {
  const leftVis =
    (lms[11]?.visibility ?? 0) +
    (lms[23]?.visibility ?? 0) +
    (lms[25]?.visibility ?? 0) +
    (lms[27]?.visibility ?? 0);
  const rightVis =
    (lms[12]?.visibility ?? 0) +
    (lms[24]?.visibility ?? 0) +
    (lms[26]?.visibility ?? 0) +
    (lms[28]?.visibility ?? 0);

  const useRight = rightVis >= leftVis;
  const shoulder = toPoint(lms[useRight ? 12 : 11]);
  const hip = toPoint(lms[useRight ? 24 : 23]);
  const knee = toPoint(lms[useRight ? 26 : 25]);
  const ankle = toPoint(lms[useRight ? 28 : 27]);
  const heel = toPoint(lms[useRight ? 30 : 29]);
  const footIndex = toPoint(lms[useRight ? 32 : 31]);
  const ear = toPoint(lms[useRight ? 8 : 7]);
  const eye = toPoint(lms[useRight ? 5 : 2]);
  const wrist = toPoint(lms[useRight ? 16 : 15]);

  const shoulderDx = Math.abs((lms[11]?.x ?? 0) - (lms[12]?.x ?? 0)) * aspectRatio;
  const torsoLen = Math.max(
    0.08,
    Math.hypot((shoulder.x - hip.x) * aspectRatio, shoulder.y - hip.y)
  );
  const widthRatio = shoulderDx / torsoLen;
  const sideViewScore = Number(Math.max(0.2, Math.min(0.98, 1.15 - widthRatio * 1.15)).toFixed(2));

  const toeDir = footIndex.x - heel.x;
  const noseDir = (lms[0]?.x ?? ear.x) - ear.x;
  const combinedDir = Math.abs(toeDir) > 0.015 ? toeDir : noseDir;
  const facing: 'left' | 'right' | 'ambiguous' =
    combinedDir > 0.01 ? 'right' : combinedDir < -0.01 ? 'left' : 'ambiguous';

  return {
    facing,
    sideViewScore,
    landmarks: { shoulder, hip, knee, ankle, heel, footIndex, ear, eye, wrist },
  };
}

export async function analyzeUploadedVideo(
  file: File,
  onProgress: (progress: PipelineProgress) => void
): Promise<{
  observations: PipelineObservations;
  objectUrl: string;
}> {
  const startTime = performance.now();
  onProgress({
    stage: 'validating',
    percent: 5,
    detail: 'Validating MP4/MOV format, file size, and video codec...',
  });

  const validation = validateVideoFile(file);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = objectUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        reject(
          new Error(
            'Could not read video stream metadata. The file may use an unsupported codec (such as HEVC/H.265 on some browsers). Re-export as H.264 MP4 or MOV.'
          )
        );
      }, 12000);
      const onReady = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0 && Number.isFinite(video.duration)) {
          window.clearTimeout(timeout);
          video.removeEventListener('loadedmetadata', onReady);
          video.removeEventListener('loadeddata', onReady);
          resolve();
        }
      };
      video.addEventListener('loadedmetadata', onReady);
      video.addEventListener('loadeddata', onReady);
      video.onerror = () => {
        window.clearTimeout(timeout);
        reject(
          new Error(
            'Unsupported or corrupted video codec. Please upload a browser-playable H.264 MP4 or QuickTime MOV clip.'
          )
        );
      };
      video.load();
    });

    if (video.readyState < 2) {
      await new Promise<void>((resolve) => {
        const t = window.setTimeout(resolve, 2500);
        const onData = () => {
          window.clearTimeout(t);
          resolve();
        };
        video.addEventListener('loadeddata', onData, { once: true });
        video.addEventListener('canplay', onData, { once: true });
      });
    }

    const durationS = video.duration;
    const width = video.videoWidth;
    const height = video.videoHeight;

    if (!Number.isFinite(durationS) || durationS <= 0 || width === 0 || height === 0) {
      throw new Error(
        'Video stream has invalid duration or dimensions. Export a valid MP4 or MOV clip.'
      );
    }
    if (durationS > VIDEO_LIMITS.maxDurationS) {
      throw new Error(
        `Video duration (${durationS.toFixed(1)}s) exceeds the 60-second maximum limit. Trim the clip to 60 seconds or less.`
      );
    }

    onProgress({
      stage: 'uploading',
      percent: 16,
      detail: 'Preparing video stream and loading MediaPipe Pose Landmarker...',
    });

    let landmarker = await getPoseLandmarker(false);

    const targetFps = Math.min(10, Math.max(6, Math.floor(180 / Math.max(1, durationS))));
    const totalSamples = Math.max(12, Math.min(200, Math.floor(durationS * targetFps)));
    const dt = durationS / totalSamples;
    const aspectRatio = width / height;

    const canvas = document.createElement('canvas');
    const analysisWidth = Math.min(640, width);
    const analysisHeight = Math.round((analysisWidth / width) * height);
    canvas.width = analysisWidth;
    canvas.height = analysisHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Unable to initialize 2D frame extraction canvas.');
    }

    const rawFrames: FrameLandmarks[] = [];
    const sideViewScores: number[] = [];
    let prevBar: BarObservation | null = null;
    let prevHip: { x: number; y: number } | null = null;
    let prevAnkleX: number | null = null;
    let ankleJitterSum = 0;

    onProgress({
      stage: 'processing',
      percent: 22,
      detail: 'Tracking pose landmarks and barbell path frame-by-frame...',
    });

    for (let i = 0; i < totalSamples; i++) {
      const t = i === 0 ? Math.min(0.02, durationS * 0.05) : Math.min(durationS - 0.02, i * dt);
      await seekVideoFrame(video, t);

      ctx.drawImage(video, 0, 0, analysisWidth, analysisHeight);

      let poses: NormalizedLandmark[][] = [];
      try {
        const result = landmarker.detect(canvas);
        poses = result.landmarks ?? [];
      } catch (detectErr) {
        if (cachedDelegate !== 'CPU') {
          console.warn('GPU pose inference failed, switching to CPU delegate:', detectErr);
          landmarker = await getPoseLandmarker(true);
          const retryResult = landmarker.detect(canvas);
          poses = retryResult.landmarks ?? [];
        } else {
          throw detectErr;
        }
      }

      const crediblePoses = poses.filter(isCredibleLifterPose);
      const chosenPose =
        crediblePoses.length > 0
          ? pickPrimaryLifterPose(crediblePoses, prevHip)
          : poses.length > 0
            ? poses[0]
            : null;

      if (chosenPose) {
        const selected = selectNearSideLandmarks(chosenPose, aspectRatio);
        sideViewScores.push(selected.sideViewScore);
        prevHip = { x: selected.landmarks.hip.x, y: selected.landmarks.hip.y };

        const bar = detectBarbellInFrame(
          ctx,
          analysisWidth,
          analysisHeight,
          selected.landmarks.shoulder,
          selected.landmarks.wrist,
          prevBar
        );
        if (bar.confidence >= 0.5) prevBar = bar;

        if (prevAnkleX !== null) {
          ankleJitterSum += Math.abs(selected.landmarks.ankle.x - prevAnkleX);
        }
        prevAnkleX = selected.landmarks.ankle.x;

        rawFrames.push({
          frameIndex: rawFrames.length,
          timestampS: Number(t.toFixed(2)),
          facing: selected.facing,
          personCount: Math.max(1, crediblePoses.length),
          landmarks: selected.landmarks,
          bar,
        });
      }

      if (i % 3 === 0 || i === totalSamples - 1) {
        const pct = 24 + Math.round(((i + 1) / totalSamples) * 60);
        onProgress({
          stage: 'processing',
          percent: pct,
          detail: `Extracting landmarks & barbell path (${t.toFixed(1)}s / ${durationS.toFixed(1)}s)...`,
        });
      }
    }

    video.pause();
    video.removeAttribute('src');
    video.load();

    const smoothedFrames = smoothTrustedTracks(rawFrames);
    const { completeReps, incompleteReps } = segmentSquatRepetitions(smoothedFrames);

    const avgSideView =
      sideViewScores.length > 0
        ? sideViewScores.reduce((a, b) => a + b, 0) / sideViewScores.length
        : 0;
    const meanAnkleJitter = rawFrames.length > 1 ? ankleJitterSum / (rawFrames.length - 1) : 0;
    const cameraStabilityScore = Number(
      Math.max(0.35, Math.min(0.99, 1 - meanAnkleJitter * 14)).toFixed(2)
    );

    const facingCounts = smoothedFrames.reduce(
      (acc, f) => {
        acc[f.facing] += 1;
        return acc;
      },
      { left: 0, right: 0, ambiguous: 0 }
    );
    const dominantFacing: 'left' | 'right' | 'ambiguous' =
      facingCounts.right >= facingCounts.left ? 'right' : 'left';

    const elapsedMs = performance.now() - startTime;
    const { qualityFlags, telemetrySummary } = deriveQualityFlagsAndTelemetry(
      smoothedFrames,
      completeReps,
      incompleteReps,
      height,
      Number(avgSideView.toFixed(2)),
      cameraStabilityScore,
      elapsedMs
    );

    const observations: PipelineObservations = {
      videoMetadata: {
        filename: file.name,
        durationS: Number(durationS.toFixed(2)),
        fps: targetFps,
        width,
        height,
        sampledFrameCount: smoothedFrames.length,
        sideViewScore: Number(avgSideView.toFixed(2)),
        cameraStabilityScore,
        facing: dominantFacing,
        isCalibratedRealWorld: false,
      },
      frames: smoothedFrames,
      repetitions: completeReps,
      incompleteReps,
      qualityFlags,
      telemetrySummary,
    };

    return { observations, objectUrl };
  } catch (err) {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export async function analyzeVideoFromUrl(
  videoUrl: string,
  filename: string,
  onProgress: (progress: PipelineProgress) => void
): Promise<{
  observations: PipelineObservations;
  objectUrl: string;
  fileSizeBytes: number;
}> {
  onProgress({
    stage: 'validating',
    percent: 3,
    detail: 'Loading reference squat MP4 video...',
  });
  const resp = await fetch(videoUrl);
  if (!resp.ok) {
    throw new Error('Could not load the reference squat video.');
  }
  const blob = await resp.blob();
  const file = new File([blob], filename, { type: blob.type || 'video/mp4' });
  const result = await analyzeUploadedVideo(file, onProgress);
  return { ...result, fileSizeBytes: file.size };
}

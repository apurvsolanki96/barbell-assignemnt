import React, { useEffect, useRef, useState } from 'react';
import { Eye, Layers, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { computeMidfootX, computeTorsoAngleDeg } from '../lib/ruleEngine.ts';
import type { FrameLandmarks, PipelineObservations, RepetitionReport } from '../types/assessment.ts';

interface AnnotatedVideoPlayerProps {
  observations: PipelineObservations;
  videoObjectUrl: string | null;
  repetitions: RepetitionReport[];
  seekTargetS: number | null;
  activeRepId: string | null;
  onSelectRep: (repId: string) => void;
}

function findNearestFrame(frames: FrameLandmarks[], timeS: number): FrameLandmarks | null {
  if (frames.length === 0) return null;
  let low = 0;
  let high = frames.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (frames[mid].timestampS < timeS) low = mid + 1;
    else high = mid;
  }
  if (low > 0) {
    const prev = frames[low - 1];
    const curr = frames[low];
    return Math.abs(prev.timestampS - timeS) <= Math.abs(curr.timestampS - timeS) ? prev : curr;
  }
  return frames[low];
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

export function AnnotatedVideoPlayer({
  observations,
  videoObjectUrl,
  repetitions,
  seekTargetS,
  activeRepId,
  onSelectRep,
}: AnnotatedVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sampleBgRef = useRef<HTMLImageElement | null>(null);

  const [currentTimeS, setCurrentTimeS] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<0.25 | 0.5 | 1>(1);
  const [showPose, setShowPose] = useState(true);
  const [showDepthLine, setShowDepthLine] = useState(true);
  const [showBarPath, setShowBarPath] = useState(true);
  const [showLabels, setShowLabels] = useState(false);

  const durationS = observations.videoMetadata.durationS;
  const videoWidth = Math.max(1, observations.videoMetadata.width);
  const videoHeight = Math.max(1, observations.videoMetadata.height);
  const canvasWidth = 960;
  const canvasHeight = Math.max(320, Math.min(1280, Math.round((canvasWidth * videoHeight) / videoWidth)));
  const isSyntheticSample = !videoObjectUrl;
  const currentFrame = findNearestFrame(observations.frames, currentTimeS);

  // Preload documentary studio reference backdrop for synthetic sample playback
  useEffect(() => {
    const img = new Image();
    img.src = '/src/assets/images/sample_squat_bottom_1796703708440.jpg';
    img.onload = () => {
      sampleBgRef.current = img;
    };
  }, []);

  // Seek when parent clicks a finding timestamp or rep marker
  useEffect(() => {
    if (seekTargetS === null || !Number.isFinite(seekTargetS)) return;
    const clamped = Math.max(0, Math.min(durationS, seekTargetS));
    setCurrentTimeS(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = clamped;
      videoRef.current.pause();
    }
    setIsPlaying(false);
  }, [seekTargetS, durationS]);

  // Playback loop for synthetic sample mode OR syncing real <video> element
  useEffect(() => {
    if (!isPlaying) return;

    if (!isSyntheticSample && videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
      videoRef.current.play().catch(() => setIsPlaying(false));
      let rafId = 0;
      const tick = () => {
        if (videoRef.current) {
          setCurrentTimeS(videoRef.current.currentTime);
          if (videoRef.current.ended) {
            setIsPlaying(false);
            return;
          }
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
      return () => {
        cancelAnimationFrame(rafId);
        videoRef.current?.pause();
      };
    }

    // Synthetic sample real-time clock playback
    let lastTs = performance.now();
    let rafId = 0;
    const step = (now: number) => {
      const dt = ((now - lastTs) / 1000) * playbackRate;
      lastTs = now;
      setCurrentTimeS((prev) => {
        const next = prev + dt;
        if (next >= durationS) {
          setIsPlaying(false);
          return durationS;
        }
        return next;
      });
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, isSyntheticSample, playbackRate, durationS]);

  // Draw synchronized biomechanical overlay onto <canvas>
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // If playing a built-in evaluation sample (no raw MP4 objectUrl), draw clean dark biomechanical stage
    if (isSyntheticSample) {
      ctx.fillStyle = '#141210';
      ctx.fillRect(0, 0, w, h);

      // Subtle architectural grid
      ctx.strokeStyle = 'rgba(242, 232, 220, 0.06)';
      ctx.lineWidth = 1;
      for (let gx = 0; gx < w; gx += 48) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
        ctx.stroke();
      }
      for (let gy = 0; gy < h; gy += 48) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }

      // Platform floor line
      const floorY =
        observations.videoMetadata.samplePreset === 'difficult_occluded' ? h * 0.985 : h * 0.885;
      ctx.strokeStyle = 'rgba(193, 83, 52, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w * 0.12, floorY);
      ctx.lineTo(w * 0.88, floorY);
      ctx.stroke();

      // Rack upright silhouettes
      ctx.fillStyle = 'rgba(242, 232, 220, 0.08)';
      ctx.fillRect(w * 0.34, h * 0.12, 10, floorY - h * 0.12);
      ctx.fillRect(w * 0.68, h * 0.12, 10, floorY - h * 0.12);

      // In difficult sample, illustrate foreground plate/rack occlusion zone
      if (observations.videoMetadata.samplePreset === 'difficult_occluded' && currentFrame) {
        const bx = currentFrame.bar.x * w;
        const by = currentFrame.bar.y * h;
        ctx.save();
        ctx.fillStyle = 'rgba(193, 83, 52, 0.18)';
        ctx.strokeStyle = 'rgba(193, 83, 52, 0.5)';
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.arc(bx - 42, by + 95, 58, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#f2e8dc';
        ctx.font = '11px "JetBrains Mono", monospace';
        ctx.fillText('Near-plate occlusion zone', bx - 115, by + 170);
        ctx.restore();
      }
    }

    if (!currentFrame) return;

    const pt = (p: { x: number; y: number }) => ({ x: p.x * w, y: p.y * h });
    const lm = currentFrame.landmarks;
    const shoulder = pt(lm.shoulder);
    const hip = pt(lm.hip);
    const knee = pt(lm.knee);
    const ankle = pt(lm.ankle);
    const heel = pt(lm.heel);
    const toe = pt(lm.footIndex);
    const ear = pt(lm.ear);

    // 1. Midfoot plumbline & Bar Path Ribbon
    if (showBarPath) {
      const { midfootX } = computeMidfootX(currentFrame);
      const footReliable = lm.heel.visibility >= 0.5 && lm.footIndex.visibility >= 0.5;
      if (footReliable) {
        ctx.save();
        ctx.strokeStyle = 'rgba(242, 232, 220, 0.45)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 5]);
        ctx.beginPath();
        ctx.moveTo(midfootX * w, h * 0.12);
        ctx.lineTo(midfootX * w, Math.min(h * 0.96, heel.y + 8));
        ctx.stroke();
        ctx.restore();

        if (showLabels) {
          ctx.fillStyle = 'rgba(242, 232, 220, 0.78)';
          ctx.font = '11px "JetBrains Mono", monospace';
          ctx.fillText('MIDFOOT PLUMBLINE', midfootX * w + 6, h * 0.15);
        }
      }

      // Draw continuous barbell path up to current frame (only reliable frames)
      const pathFrames = observations.frames.filter(
        (f) => f.timestampS <= currentFrame.timestampS && f.bar.method !== 'unavailable' && f.bar.confidence >= 0.65
      );
      if (pathFrames.length > 1) {
        ctx.save();
        ctx.strokeStyle = '#b6ff2e';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        pathFrames.forEach((pf, idx) => {
          const px = pf.bar.x * w;
          const py = pf.bar.y * h;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
        ctx.restore();
      }

      // Current barbell sleeve marker
      if (currentFrame.bar.method !== 'unavailable' && currentFrame.bar.confidence >= 0.5) {
        const bx = currentFrame.bar.x * w;
        const by = currentFrame.bar.y * h;
        const plateR = (currentFrame.bar.radiusNorm ?? 0.065) * Math.min(w, h);
        ctx.save();
        ctx.strokeStyle = currentFrame.bar.confidence >= 0.75 ? '#b6ff2e' : '#c15334';
        ctx.lineWidth = 2;
        if (currentFrame.bar.confidence < 0.75) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.arc(bx, by, plateR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = currentFrame.bar.confidence >= 0.75 ? '#b6ff2e' : '#c15334';
        ctx.beginPath();
        ctx.arc(bx, by, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        if (showLabels) {
          ctx.fillStyle = currentFrame.bar.confidence >= 0.75 ? '#b6ff2e' : '#f2a186';
          ctx.font = '11px "JetBrains Mono", monospace';
          ctx.fillText(
            `BAR ${Math.round(currentFrame.bar.confidence * 100)}%`,
            bx + plateR + 6,
            by + 4
          );
        }
      } else if (showLabels) {
        ctx.fillStyle = '#f2a186';
        ctx.font = '11px "JetBrains Mono", monospace';
        ctx.fillText('BAR TRACK UNAVAILABLE (LOW CONFIDENCE)', 18, 28);
      }
    }

    // 2. Depth reference horizontal line (patella level vs hip crease estimate)
    if (showDepthLine) {
      const hipReliable = lm.hip.visibility >= 0.75;
      const kneeReliable = lm.knee.visibility >= 0.75;
      const belowParallel = lm.hip.y - lm.knee.y >= 0.005;

      ctx.save();
      ctx.strokeStyle =
        !hipReliable || !kneeReliable
          ? 'rgba(242, 232, 220, 0.45)'
          : belowParallel
            ? '#b6ff2e'
            : '#c15334';
      ctx.lineWidth = 1.75;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(Math.min(hip.x, knee.x) - 55, knee.y);
      ctx.lineTo(Math.max(hip.x, knee.x) + 55, knee.y);
      ctx.stroke();
      ctx.restore();

      if (showLabels) {
        ctx.fillStyle =
          !hipReliable || !kneeReliable ? '#e7dac9' : belowParallel ? '#b6ff2e' : '#f29e82';
        ctx.font = '11px "JetBrains Mono", monospace';
        const depthText =
          !hipReliable || !kneeReliable
            ? 'PATELLA LINE (OCCLUDED)'
            : belowParallel
              ? 'HIP BELOW PATELLA'
              : 'HIP ABOVE PATELLA';
        ctx.fillText(depthText, Math.max(hip.x, knee.x) + 60, knee.y + 4);
      }
    }

    // 3. Pose Skeleton & Landmarks
    if (showPose) {
      const drawSegment = (
        a: { x: number; y: number },
        b: { x: number; y: number },
        minVis: number
      ) => {
        ctx.save();
        ctx.strokeStyle = minVis >= 0.75 ? '#f2e8dc' : '#c15334';
        ctx.lineWidth = minVis >= 0.75 ? 3 : 2;
        if (minVis < 0.75) ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.restore();
      };

      drawSegment(ear, shoulder, Math.min(lm.ear.visibility, lm.shoulder.visibility));
      drawSegment(shoulder, hip, Math.min(lm.shoulder.visibility, lm.hip.visibility));
      drawSegment(hip, knee, Math.min(lm.hip.visibility, lm.knee.visibility));
      drawSegment(knee, ankle, Math.min(lm.knee.visibility, lm.ankle.visibility));
      drawSegment(ankle, heel, Math.min(lm.ankle.visibility, lm.heel.visibility));
      drawSegment(heel, toe, Math.min(lm.heel.visibility, lm.footIndex.visibility));

      const joints: Array<{
        label: string;
        pos: { x: number; y: number };
        vis: number;
        source: 'observed' | 'estimated';
      }> = [
        { label: 'SHOULDER', pos: shoulder, vis: lm.shoulder.visibility, source: lm.shoulder.source },
        { label: 'HIP', pos: hip, vis: lm.hip.visibility, source: lm.hip.source },
        { label: 'KNEE', pos: knee, vis: lm.knee.visibility, source: lm.knee.source },
        { label: 'ANKLE', pos: ankle, vis: lm.ankle.visibility, source: lm.ankle.source },
        { label: 'HEEL', pos: heel, vis: lm.heel.visibility, source: lm.heel.source },
        { label: 'TOE', pos: toe, vis: lm.footIndex.visibility, source: lm.footIndex.source },
      ];

      for (const j of joints) {
        const reliable = j.vis >= 0.75;
        ctx.save();
        ctx.fillStyle = reliable ? '#b6ff2e' : '#c15334';
        ctx.strokeStyle = '#141210';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(j.pos.x, j.pos.y, reliable ? 5.5 : 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        if (showLabels && ['SHOULDER', 'HIP', 'KNEE', 'ANKLE'].includes(j.label)) {
          ctx.fillStyle = reliable ? '#f2e8dc' : '#f29e82';
          ctx.font = '10px "JetBrains Mono", monospace';
          const tag = `${j.label} ${Math.round(j.vis * 100)}%${j.source === 'estimated' ? ' (est)' : ''}`;
          ctx.fillText(tag, j.pos.x - 86, j.pos.y - 8);
        }
      }
    }
  }, [
    currentFrame,
    isSyntheticSample,
    observations,
    showBarPath,
    showDepthLine,
    showLabels,
    showPose,
  ]);

  function stepFrame(delta: number) {
    setIsPlaying(false);
    const stepS = 1 / Math.max(6, observations.videoMetadata.fps);
    const next = Math.max(0, Math.min(durationS, currentTimeS + delta * stepS));
    setCurrentTimeS(next);
    if (videoRef.current) {
      videoRef.current.currentTime = next;
    }
  }

  function handleScrub(e: React.ChangeEvent<HTMLInputElement>) {
    const val = Number(e.target.value);
    setIsPlaying(false);
    setCurrentTimeS(val);
    if (videoRef.current) {
      videoRef.current.currentTime = val;
    }
  }

  const torsoAngle = currentFrame ? computeTorsoAngleDeg(currentFrame) : null;

  return (
    <div className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#141210] text-[#f2e8dc] overflow-hidden">
      {/* Top Overlay Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-[#f2e8dc]/15 px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs font-mono text-[#d4c4b0] min-w-0">
          <span className="truncate max-w-[200px] text-[#f2e8dc]">
            {observations.videoMetadata.filename}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums whitespace-nowrap">
            {observations.videoMetadata.width}×{observations.videoMetadata.height}
          </span>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <button
            type="button"
            onClick={() => setShowPose((v) => !v)}
            className={`min-h-[38px] md:min-h-[30px] px-3 rounded-lg text-xs font-mono transition-transform active:scale-[0.97] whitespace-nowrap shrink-0 ${
              showPose
                ? 'bg-[#b6ff2e] text-[#141210] font-semibold'
                : 'bg-[#f2e8dc]/10 text-[#d4c4b0] hover:bg-[#f2e8dc]/20'
            }`}
          >
            Pose
          </button>
          <button
            type="button"
            onClick={() => setShowDepthLine((v) => !v)}
            className={`min-h-[38px] md:min-h-[30px] px-3 rounded-lg text-xs font-mono transition-transform active:scale-[0.97] whitespace-nowrap shrink-0 ${
              showDepthLine
                ? 'bg-[#b6ff2e] text-[#141210] font-semibold'
                : 'bg-[#f2e8dc]/10 text-[#d4c4b0] hover:bg-[#f2e8dc]/20'
            }`}
          >
            Depth
          </button>
          <button
            type="button"
            onClick={() => setShowBarPath((v) => !v)}
            className={`min-h-[38px] md:min-h-[30px] px-3 rounded-lg text-xs font-mono transition-transform active:scale-[0.97] whitespace-nowrap shrink-0 ${
              showBarPath
                ? 'bg-[#b6ff2e] text-[#141210] font-semibold'
                : 'bg-[#f2e8dc]/10 text-[#d4c4b0] hover:bg-[#f2e8dc]/20'
            }`}
          >
            Bar Path
          </button>
          <button
            type="button"
            onClick={() => setShowLabels((v) => !v)}
            className={`min-h-[38px] md:min-h-[30px] inline-flex items-center gap-1 px-3 rounded-lg text-xs font-mono transition-transform active:scale-[0.97] whitespace-nowrap shrink-0 ${
              showLabels
                ? 'bg-[#f2e8dc]/20 text-[#f2e8dc]'
                : 'bg-[#f2e8dc]/10 text-[#a09386] hover:bg-[#f2e8dc]/20'
            }`}
            title="Toggle confidence labels"
          >
            <Eye className="h-3.5 w-3.5" />
            <span>Labels</span>
          </button>
        </div>
      </div>

      {/* Synchronized Video + Canvas Stage */}
      <div
        className="relative mx-auto w-full bg-[#141210] max-h-[560px]"
        style={{ aspectRatio: `${videoWidth} / ${videoHeight}` }}
      >
        {videoObjectUrl && (
          <video
            ref={videoRef}
            src={videoObjectUrl}
            muted
            playsInline
            onEnded={() => setIsPlaying(false)}
            className="h-full w-full object-contain"
          />
        )}

        <canvas
          ref={canvasRef}
          width={canvasWidth}
          height={canvasHeight}
          className="pointer-events-none absolute inset-0 h-full w-full object-contain"
        />
      </div>

      {/* Live Frame Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 border-t border-[#f2e8dc]/15 bg-[#1b1815] px-4 py-2.5 font-mono text-xs tabular-nums">
        <div>
          <span className="text-[#9e9184] block text-[11px]">Time</span>
          <span className="text-[#f2e8dc]">{formatClock(currentTimeS)}</span>
        </div>
        <div>
          <span className="text-[#9e9184] block text-[11px]">Depth Position</span>
          <span
            className={
              currentFrame && currentFrame.landmarks.hip.y - currentFrame.landmarks.knee.y >= 0.005
                ? 'text-[#b6ff2e]'
                : 'text-[#f2e8dc]'
            }
          >
            {currentFrame
              ? currentFrame.landmarks.hip.y - currentFrame.landmarks.knee.y >= 0.005
                ? 'Below parallel'
                : 'Above parallel'
              : '—'}
          </span>
        </div>
        <div>
          <span className="text-[#9e9184] block text-[11px]">Torso Angle</span>
          <span className="text-[#f2e8dc]">
            {torsoAngle !== null ? `${torsoAngle.toFixed(1)}°` : '—'}
          </span>
        </div>
        <div>
          <span className="text-[#9e9184] block text-[11px]">Bar Path</span>
          <span
            className={
              currentFrame && currentFrame.bar.confidence >= 0.65
                ? 'text-[#b6ff2e]'
                : 'text-[#e07a5f]'
            }
          >
            {currentFrame && currentFrame.bar.method !== 'unavailable'
              ? 'Tracked'
              : 'Not visible'}
          </span>
        </div>
      </div>

      {/* Scrubber with Repetition Bottom Markers */}
      <div className="px-4 pt-3 pb-4 space-y-3 border-t border-[#f2e8dc]/10">
        <div className="relative pt-4">
          {repetitions.map((rep) => {
            const pct = durationS > 0 ? (rep.bottom_time_s / durationS) * 100 : 0;
            const isSelected = activeRepId === rep.rep_id;
            return (
              <button
                key={rep.rep_id}
                type="button"
                onClick={() => {
                  onSelectRep(rep.rep_id);
                  setIsPlaying(false);
                  setCurrentTimeS(rep.bottom_time_s);
                  if (videoRef.current) videoRef.current.currentTime = rep.bottom_time_s;
                }}
                style={{ left: `${Math.min(95, Math.max(5, pct))}%` }}
                className={`absolute -top-0.5 -translate-x-1/2 px-2 py-1 rounded-md text-[11px] font-mono transition-colors whitespace-nowrap ${
                  isSelected
                    ? 'bg-[#b6ff2e] text-[#141210] font-semibold'
                    : 'bg-[#c15334] text-[#faf5ee] hover:bg-[#d86443]'
                }`}
                title={`Jump to ${rep.rep_id} bottom (${formatClock(rep.bottom_time_s)})`}
              >
                {rep.rep_id.replace('rep_', 'R')}▼
              </button>
            );
          })}

          <input
            type="range"
            min={0}
            max={Math.max(0.1, durationS)}
            step={0.05}
            value={Math.min(durationS, currentTimeS)}
            onChange={handleScrub}
            aria-label="Video timeline scrubber"
            className="w-full mt-4 h-3 accent-[#b6ff2e] cursor-pointer"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (currentTimeS >= durationS - 0.05) setCurrentTimeS(0);
                setIsPlaying((p) => !p);
              }}
              className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-[#b6ff2e] px-4 text-xs font-semibold text-[#141210] hover:bg-[#c8ff62] active:scale-[0.98] transition-transform whitespace-nowrap"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              <span>{isPlaying ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              onClick={() => stepFrame(-1)}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1 rounded-xl border border-[#f2e8dc]/20 px-3 text-xs font-mono text-[#f2e8dc] hover:bg-[#f2e8dc]/10 active:scale-[0.97] transition-transform"
              title="Step back 1 sampled frame"
            >
              <SkipBack className="h-4 w-4" />
              <span className="hidden sm:inline">-1f</span>
            </button>

            <button
              type="button"
              onClick={() => stepFrame(1)}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1 rounded-xl border border-[#f2e8dc]/20 px-3 text-xs font-mono text-[#f2e8dc] hover:bg-[#f2e8dc]/10 active:scale-[0.97] transition-transform"
              title="Step forward 1 sampled frame"
            >
              <span className="hidden sm:inline">+1f</span>
              <SkipForward className="h-4 w-4" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <Layers className="h-3.5 w-3.5 text-[#9e9184] hidden sm:block" aria-hidden="true" />
            <div className="flex items-center rounded-xl bg-[#f2e8dc]/10 p-1 font-mono text-xs">
              {([0.25, 0.5, 1] as const).map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => setPlaybackRate(rate)}
                  className={`min-h-[36px] min-w-[42px] px-2 rounded-lg transition-colors ${
                    playbackRate === rate
                      ? 'bg-[#f2e8dc] text-[#141210] font-semibold'
                      : 'text-[#d4c4b0] hover:text-white'
                  }`}
                >
                  {rate}x
                </button>
              ))}
            </div>
            <span className="font-mono text-xs text-[#9e9184] tabular-nums ml-1">
              {formatClock(currentTimeS)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  Download,
  HelpCircle,
  History,
  Play,
  PlayCircle,
  Plus,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import {
  apiClient,
  type AnalysisSummaryItem,
  type UserProfile,
} from '../lib/apiClient.ts';
import {
  analyzeUploadedVideo,
  analyzeVideoFromUrl,
  REFERENCE_SQUAT_VIDEO_URL,
  VIDEO_LIMITS,
  type PipelineProgress,
  type ProcessingStage,
} from '../lib/videoPipeline.ts';
import type {
  AnalysisReport,
  AssessmentStatus,
  Finding,
  PipelineObservations,
} from '../types/assessment.ts';
import { AnnotatedVideoPlayer } from './AnnotatedVideoPlayer.tsx';
import { PWAInstallButton } from './PWAInstallBanner.tsx';

interface DashboardWorkspaceProps {
  profile: UserProfile;
  onSignOut: () => void;
}

type WorkspaceTab = 'workspace' | 'history';
type StatusFilter = 'ALL' | AssessmentStatus;
type JsonViewMode = 'findings_15' | 'full_report';

const NON_SIDE_VIEW_CRITERIA = new Set([
  'stance_width_and_toe_angle',
  'knees_parallel_to_feet',
  'eye_gaze',
]);

const PROCESSING_STEPS: Array<{ id: ProcessingStage; label: string }> = [
  { id: 'validating', label: 'Validating' },
  { id: 'uploading', label: 'Uploading' },
  { id: 'processing', label: 'Processing' },
  { id: 'completed', label: 'Completed' },
];

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

function StatusDisplay({ status }: { status: AssessmentStatus }) {
  if (status === 'Meets standard') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-[#385200]">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        <span>Meets standard</span>
      </span>
    );
  }
  if (status === 'Does not meet standard') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-[#9f3e23]">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        <span>Does not meet standard</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-[#5c534a]">
      <HelpCircle className="h-3.5 w-3.5 shrink-0" />
      <span>Cannot assess</span>
    </span>
  );
}

export function DashboardWorkspace({ profile, onSignOut }: DashboardWorkspaceProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('workspace');
  const [showMobileSheet, setShowMobileSheet] = useState(false);

  // Active analysis state
  const [activeAnalysisId, setActiveAnalysisId] = useState<string | null>(null);
  const [activeReport, setActiveReport] = useState<AnalysisReport | null>(null);
  const [activeObservations, setActiveObservations] = useState<PipelineObservations | null>(null);
  const [videoObjectUrl, setVideoObjectUrl] = useState<string | null>(null);
  const [activeRepId, setActiveRepId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [seekTargetS, setSeekTargetS] = useState<number | null>(null);
  const [showUnobservable, setShowUnobservable] = useState(false);

  // Inspect Analysis JSON Drawer state (PRD FR-10)
  const [showJsonDrawer, setShowJsonDrawer] = useState(false);
  const [jsonViewMode, setJsonViewMode] = useState<JsonViewMode>('findings_15');
  const [jsonCopied, setJsonCopied] = useState(false);

  // Upload & processing pipeline state (explicit 5 states)
  const [pipelineProgress, setPipelineProgress] = useState<PipelineProgress | null>(null);
  const [pipelineError, setPipelineError] = useState<string | null>(null);

  // Stored history
  const [history, setHistory] = useState<AnalysisSummaryItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);

  async function refreshUserData() {
    setLoadingHistory(true);
    try {
      const analysesRes = await apiClient.listAnalyses();
      setHistory(analysesRes.analyses);
    } catch {
      // Handled via unauthorized callback
    } finally {
      setLoadingHistory(false);
    }
  }

  useEffect(() => {
    refreshUserData();
  }, []);

  useEffect(() => {
    return () => {
      if (videoObjectUrl && videoObjectUrl.startsWith('blob:')) {
        URL.revokeObjectURL(videoObjectUrl);
      }
    };
  }, [videoObjectUrl]);

  async function finalizeEvaluation(
    observations: PipelineObservations,
    objectUrl: string,
    fileSizeBytes: number,
    mimeType: string,
    isSample: boolean
  ) {
    setPipelineProgress({
      stage: 'processing',
      percent: 90,
      detail: 'Evaluating extracted observations deterministically against squat_assessment_skill.json...',
    });

    const res = await apiClient.evaluateObservations({
      observations,
      useGeminiNarrative: true,
      isSample,
      fileSizeBytes,
      mimeType,
    });

    if (videoObjectUrl && videoObjectUrl.startsWith('blob:')) {
      URL.revokeObjectURL(videoObjectUrl);
    }
    setVideoObjectUrl(objectUrl);
    setActiveAnalysisId(res.analysisId);
    setActiveReport(res.report);
    setActiveObservations(res.observations);
    setActiveRepId(res.report.repetitions[0]?.rep_id ?? null);
    setSeekTargetS(res.report.repetitions[0]?.bottom_time_s ?? 0);
    setStatusFilter('ALL');
    setShowUnobservable(false);
    setPipelineProgress({
      stage: 'completed',
      percent: 100,
      detail: `Completed — ${res.report.summary.reps_detected} repetition${
        res.report.summary.reps_detected === 1 ? '' : 's'
      } assessed (skill v${res.report.skill_version}).`,
    });
    await refreshUserData();
  }

  async function handleFileSelected(file: File) {
    setShowMobileSheet(false);
    setPipelineError(null);
    setActiveTab('workspace');

    try {
      const { observations, objectUrl } = await analyzeUploadedVideo(file, (prog) => {
        setPipelineProgress(prog);
      });
      await finalizeEvaluation(
        observations,
        objectUrl,
        file.size,
        file.type || 'video/mp4',
        false
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Video analysis failed.';
      setPipelineError(message);
      setActiveReport(null);
      setActiveObservations(null);
      setPipelineProgress({
        stage: 'failed',
        percent: 100,
        detail: message,
      });
      await refreshUserData();
    }
  }

  async function handleRunReferenceVideo() {
    setShowMobileSheet(false);
    setPipelineError(null);
    setActiveTab('workspace');

    try {
      const { observations, objectUrl, fileSizeBytes } = await analyzeVideoFromUrl(
        REFERENCE_SQUAT_VIDEO_URL,
        'reference_barbell_squat.mp4',
        (prog) => {
          setPipelineProgress(prog);
        }
      );
      await finalizeEvaluation(observations, objectUrl, fileSizeBytes, 'video/mp4', true);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not analyze reference video.';
      setPipelineError(message);
      setPipelineProgress({
        stage: 'failed',
        percent: 100,
        detail: message,
      });
    }
  }

  async function handleLoadSavedAnalysis(analysisId: string) {
    setPipelineError(null);
    try {
      const { analysis } = await apiClient.getAnalysis(analysisId);
      if (!analysis.reportJson || !analysis.observationsJson) {
        setPipelineError(
          analysis.errorMessage || 'This saved analysis did not produce a completed report.'
        );
        return;
      }
      if (videoObjectUrl && videoObjectUrl.startsWith('blob:')) {
        URL.revokeObjectURL(videoObjectUrl);
      }
      setVideoObjectUrl(analysis.isSample ? REFERENCE_SQUAT_VIDEO_URL : null);
      setActiveAnalysisId(analysis.analysisId);
      setActiveReport(analysis.reportJson);
      setActiveObservations(analysis.observationsJson);
      setActiveRepId(analysis.reportJson.repetitions[0]?.rep_id ?? null);
      setSeekTargetS(analysis.reportJson.repetitions[0]?.bottom_time_s ?? 0);
      setStatusFilter('ALL');
      setShowUnobservable(false);
      setActiveTab('workspace');
    } catch (err) {
      setPipelineError(err instanceof Error ? err.message : 'Unable to load analysis.');
    }
  }

  async function handleDeleteSavedAnalysis(analysisId: string) {
    try {
      await apiClient.deleteAnalysis(analysisId);
      if (activeAnalysisId === analysisId) {
        setActiveAnalysisId(null);
        setActiveReport(null);
        setActiveObservations(null);
      }
      await refreshUserData();
    } catch (err) {
      setPipelineError(err instanceof Error ? err.message : 'Unable to delete analysis.');
    }
  }

  async function handleDeleteAccount() {
    try {
      await apiClient.deleteAccount();
      onSignOut();
    } catch (err) {
      setPipelineError(err instanceof Error ? err.message : 'Account deletion failed.');
    }
  }

  const currentRepReport = useMemo(() => {
    if (!activeReport) return null;
    return (
      activeReport.repetitions.find((r) => r.rep_id === activeRepId) ??
      activeReport.repetitions[0] ??
      null
    );
  }, [activeReport, activeRepId]);

  const { primaryFindings, nonSideViewFindings } = useMemo(() => {
    if (!currentRepReport) {
      return { primaryFindings: [] as Finding[], nonSideViewFindings: [] as Finding[] };
    }
    const all = currentRepReport.findings;
    if (statusFilter !== 'ALL') {
      return {
        primaryFindings: all.filter((f) => f.status === statusFilter),
        nonSideViewFindings: [],
      };
    }
    return {
      primaryFindings: all.filter((f) => !NON_SIDE_VIEW_CRITERIA.has(f.criterion_id)),
      nonSideViewFindings: all.filter((f) => NON_SIDE_VIEW_CRITERIA.has(f.criterion_id)),
    };
  }, [currentRepReport, statusFilter]);

  const framingWarnings = useMemo(() => {
    if (!activeObservations) return [];
    return activeObservations.qualityFlags
      .filter((f) => f.severity !== 'info')
      .map((f) => f.message);
  }, [activeObservations]);

  const formattedAuditJson = useMemo(() => {
    if (!activeReport) return '';
    if (jsonViewMode === 'findings_15') {
      const flatFindings = activeReport.repetitions.flatMap((r) => r.findings);
      return JSON.stringify(flatFindings, null, 2);
    }
    return JSON.stringify(activeReport, null, 2);
  }, [activeReport, jsonViewMode]);

  async function handleCopyJson() {
    if (!formattedAuditJson) return;
    try {
      await navigator.clipboard.writeText(formattedAuditJson);
      setJsonCopied(true);
      window.setTimeout(() => setJsonCopied(false), 2000);
    } catch {
      // Clipboard API unavailable
    }
  }

  function handleDownloadJson() {
    if (!formattedAuditJson || !activeReport) return;
    const blob = new Blob([formattedAuditJson], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeReport.analysis_id}_${jsonViewMode}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function jumpToFinding(finding: Finding) {
    setSeekTargetS(finding.timestamp_frame.timestamp_s + Math.random() * 0.0001);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function jumpToTimestamp(sec: number) {
    setSeekTargetS(sec + Math.random() * 0.0001);
  }

  const isBusy =
    pipelineProgress !== null && !['completed', 'failed'].includes(pipelineProgress.stage);

  const mobilePageTitles: Record<WorkspaceTab, string> = {
    workspace: 'Squat Check',
    history: 'History',
  };

  return (
    <div className="min-h-screen bg-[#f2e8dc] text-[#1c1917] flex flex-col">
      {/* Hidden native inputs: MP4 / MOV upload & camera capture */}
      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/quicktime,.mp4,.mov"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleFileSelected(f);
          e.target.value = '';
        }}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="video/mp4,video/quicktime,.mp4,.mov"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleFileSelected(f);
          e.target.value = '';
        }}
      />

      {/* Clean 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[#d4c4b0] bg-[#f2e8dc]/95 backdrop-blur-md pt-safe">
        <div className="mx-auto flex h-12 md:h-auto max-w-[1320px] items-center justify-between gap-4 md:gap-8 px-4 sm:px-6 md:py-3.5">
          <button
            type="button"
            onClick={() => setActiveTab('workspace')}
            className="inline-flex items-center gap-2.5 font-display text-base sm:text-lg md:text-xl font-bold tracking-tight text-[#1c1917] whitespace-nowrap shrink-0"
          >
            <img
              src="/assets/aistudio/image_e6888b8b.png"
              alt="AI Squat Analysis logo"
              referrerPolicy="no-referrer"
              className="h-8 w-8 rounded-md object-cover object-top mix-blend-multiply shrink-0"
            />
            <span>AI Squat Analysis</span>
          </button>

          <span className="md:hidden font-display text-sm font-semibold text-[#5c534a] truncate">
            {mobilePageTitles[activeTab]}
          </span>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
            {(
              [
                { id: 'workspace', label: 'Analyze' },
                { id: 'history', label: 'History' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  activeTab === item.id
                    ? 'border-[#c15334] text-[#1c1917] font-semibold'
                    : 'border-transparent text-[#5c534a] hover:text-[#1c1917]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden lg:inline text-xs font-mono text-[#5c534a] truncate max-w-[200px]">
              {profile.email}
            </span>
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={onSignOut}
              className="min-h-[36px] md:min-h-[34px] px-3.5 py-1.5 text-xs font-medium rounded-lg md:rounded-md bg-[#141210] text-[#f2e8dc] hover:bg-[#2a2521] active:scale-[0.97] transition-transform whitespace-nowrap shrink-0"
            >
              Sign Out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 sm:px-6 pt-5 pb-24 md:py-7">
        {/* ================================================================= */}
        {/* TAB 1: ANALYZE WORKSPACE                                          */}
        {/* ================================================================= */}
        {activeTab === 'workspace' && (
          <div className="space-y-6">
            {/* Compact Upload Action Bar + Explicit 5-State Processing Indicator */}
            {(activeReport || pipelineProgress || pipelineError) && (
              <section className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4 sm:p-5">
                <div className="grid grid-cols-2 gap-2.5 md:hidden">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => cameraInputRef.current?.click()}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#a84427] px-3 text-sm font-medium text-[#faf5ee] active:scale-[0.98] disabled:opacity-50 transition-transform"
                  >
                    <Camera className="h-4 w-4 shrink-0" />
                    <span>Record Squat</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => setShowMobileSheet(true)}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#141210] px-3 text-sm font-medium text-[#b6ff2e] active:scale-[0.98] disabled:opacity-50 transition-transform"
                  >
                    <Plus className="h-4 w-4 shrink-0" />
                    <span>Upload / Demo</span>
                  </button>
                </div>

                <div className="hidden md:flex items-center justify-between gap-4">
                  <div className="flex items-center gap-4">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isBusy}
                      className="min-h-[42px] inline-flex items-center gap-2 rounded-md bg-[#a84427] px-5 py-2 text-sm font-medium text-[#faf5ee] hover:bg-[#8f381f] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Upload className="h-4 w-4" />
                      <span>Upload MP4 / MOV</span>
                    </button>
                    <span className="text-xs font-mono text-[#5c534a]">
                      Side-view MP4 or MOV · Max {VIDEO_LIMITS.maxDurationS}s / 200 MB
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    {activeReport && (
                      <button
                        type="button"
                        onClick={() => setShowJsonDrawer(true)}
                        className="min-h-[40px] inline-flex items-center gap-1.5 rounded-md border border-[#141210] bg-[#141210] px-3.5 py-2 text-xs font-mono font-medium text-[#b6ff2e] hover:bg-[#2a2521] transition-colors whitespace-nowrap shrink-0"
                      >
                        <Code2 className="h-3.5 w-3.5" />
                        <span>Inspect Analysis JSON</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={handleRunReferenceVideo}
                      className="min-h-[40px] inline-flex items-center gap-1.5 rounded-md border border-[#d4c4b0] bg-[#f2e8dc] px-3.5 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#e7dac9] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <PlayCircle className="h-3.5 w-3.5 text-[#385200]" />
                      <span>Try Reference Video</span>
                    </button>
                  </div>
                </div>

                {/* Explicit Processing State Indicator: validating -> uploading -> processing -> completed | failed */}
                {pipelineProgress && (
                  <div className="mt-4 pt-3.5 border-t border-[#e7dac9] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                        {PROCESSING_STEPS.map((st, idx) => {
                          const stageOrder: Record<ProcessingStage, number> = {
                            validating: 0,
                            uploading: 1,
                            processing: 2,
                            completed: 3,
                            failed: -1,
                          };
                          const currentRank = stageOrder[pipelineProgress.stage];
                          const isCurrent = pipelineProgress.stage === st.id;
                          const isDone =
                            pipelineProgress.stage !== 'failed' && currentRank > idx;

                          return (
                            <span
                              key={st.id}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border ${
                                isCurrent
                                  ? 'bg-[#141210] text-[#b6ff2e] border-[#141210] font-semibold'
                                  : isDone
                                    ? 'bg-[#b6ff2e]/25 text-[#385200] border-[#385200]/30'
                                    : 'bg-[#f2e8dc] text-[#7a6f64] border-[#d4c4b0]'
                              }`}
                            >
                              {isDone && <Check className="h-3 w-3" />}
                              <span>{st.label}</span>
                            </span>
                          );
                        })}
                        {pipelineProgress.stage === 'failed' && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-[#c15334] text-[#faf5ee] border-[#c15334] font-semibold">
                            <XCircle className="h-3 w-3" />
                            <span>Failed</span>
                          </span>
                        )}
                      </div>

                      <span className="font-mono text-xs tabular-nums text-[#5c534a] shrink-0">
                        {pipelineProgress.percent}%
                      </span>
                    </div>

                    <div className="text-xs font-mono text-[#4a423b] truncate">
                      {pipelineProgress.detail}
                    </div>

                    {pipelineProgress.stage !== 'completed' && (
                      <div className="h-2 w-full rounded-full bg-[#e7dac9] overflow-hidden">
                        <div
                          style={{ width: `${pipelineProgress.percent}%` }}
                          className={`h-full transition-all duration-200 ${
                            pipelineProgress.stage === 'failed' ? 'bg-[#c15334]' : 'bg-[#141210]'
                          }`}
                        />
                      </div>
                    )}
                  </div>
                )}

                {pipelineError && (
                  <div
                    role="alert"
                    className="mt-4 rounded-xl md:rounded-md border border-[#c15334]/40 bg-[#c15334]/10 px-4 py-3 text-sm text-[#9f3e23] space-y-1.5"
                  >
                    <div>
                      <strong className="font-semibold">Analysis stopped ({pipelineProgress?.stage ?? 'failed'}):</strong>{' '}
                      {pipelineError}
                    </div>
                    <p className="text-xs text-[#6f3320]">
                      Recording checklist: side-on stationary camera · full body, feet, and barbell
                      in frame · good lighting · 1 athlete starting and finishing standing upright ·
                      H.264 MP4 or MOV (&le;60s, &le;200 MB).
                    </p>
                  </div>
                )}
              </section>
            )}

            {/* Empty State with Live Looping Reference Video */}
            {!activeReport || !activeObservations ? (
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                <div className="lg:col-span-5 rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-6 sm:p-7 flex flex-col justify-between gap-6">
                  <div className="space-y-4">
                    <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#1c1917] leading-tight">
                      Check your side-view squat
                    </h1>
                    <p className="text-sm text-[#4a423b] leading-relaxed">
                      Upload a side-angle MP4 or MOV clip to segment repetitions, track pose
                      landmarks and barbell path, and evaluate every criterion deterministically
                      against <code className="font-mono text-xs">squat_assessment_skill.json</code>.
                    </p>

                    <div className="space-y-2.5 pt-2 border-t border-[#e7dac9] text-sm text-[#4a423b]">
                      <div className="flex items-start gap-2.5">
                        <span className="font-mono text-xs text-[#9f3e23] mt-0.5">01</span>
                        <span>Place a stationary camera level and directly to your side.</span>
                      </div>
                      <div className="flex items-start gap-2.5">
                        <span className="font-mono text-xs text-[#9f3e23] mt-0.5">02</span>
                        <span>Keep full body, both feet on floor, and barbell plates inside frame.</span>
                      </div>
                      <div className="flex items-start gap-2.5">
                        <span className="font-mono text-xs text-[#9f3e23] mt-0.5">03</span>
                        <span>1 athlete, 1 set · MP4 or MOV · Max 60s / 200 MB.</span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5 pt-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => fileInputRef.current?.click()}
                        className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl md:rounded-md bg-[#a84427] px-5 py-2.5 text-sm font-medium text-[#faf5ee] hover:bg-[#8f381f] active:scale-[0.98] disabled:opacity-50 transition-all"
                      >
                        <Upload className="h-4 w-4 shrink-0" />
                        <span>Upload MP4 / MOV Video</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => cameraInputRef.current?.click()}
                        className="w-full md:hidden min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-[#d4c4b0] bg-[#f2e8dc] px-4 py-2.5 text-sm font-medium text-[#1c1917] active:scale-[0.98] disabled:opacity-50 transition-all"
                      >
                        <Camera className="h-4 w-4 shrink-0" />
                        <span>Record With Camera</span>
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={handleRunReferenceVideo}
                      className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 rounded-xl md:rounded-md border border-[#d4c4b0] bg-[#f2e8dc] px-4 py-2 text-sm font-medium text-[#1c1917] hover:bg-[#e7dac9] active:scale-[0.98] disabled:opacity-50 transition-all"
                    >
                      <Play className="h-4 w-4 text-[#385200] shrink-0" />
                      <span>Run Real Check on Reference Video</span>
                    </button>
                  </div>
                </div>

                <div className="lg:col-span-7 rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#141210] overflow-hidden flex flex-col">
                  <div className="relative flex-1 min-h-[260px] bg-[#141210]">
                    <video
                      src={REFERENCE_SQUAT_VIDEO_URL}
                      autoPlay
                      loop
                      muted
                      playsInline
                      className="h-full w-full object-cover"
                    />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#141210]/90 via-[#141210]/45 to-transparent p-5 flex flex-wrap items-end justify-between gap-3">
                      <div>
                        <p className="font-mono text-xs text-[#b6ff2e]">
                          How it works · Reference Side-View Clip
                        </p>
                        <p className="text-sm text-[#f2e8dc] mt-0.5">
                          Clear side-profile framing with full feet, hips, and barbell visible
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={handleRunReferenceVideo}
                        className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg md:rounded-md bg-[#b6ff2e] px-4 py-2 text-xs font-semibold text-[#141210] hover:bg-[#c8ff62] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                      >
                        <PlayCircle className="h-4 w-4 shrink-0" />
                        <span>Analyze This Clip</span>
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            ) : (
              /* Active Assessment View */
              <div className="space-y-5">
                {/* Summary Strip */}
                <section className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4 sm:p-5">
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                    <div className="lg:col-span-7 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="font-display text-base sm:text-lg font-bold text-[#1c1917]">
                          Priority Focus
                        </h2>
                        <button
                          type="button"
                          onClick={() => setShowJsonDrawer(true)}
                          className="md:hidden inline-flex items-center gap-1 rounded-lg bg-[#141210] px-2.5 py-1 text-[11px] font-mono text-[#b6ff2e]"
                        >
                          <Code2 className="h-3.5 w-3.5" />
                          <span>Inspect JSON</span>
                        </button>
                      </div>
                      <p className="text-sm text-[#4a423b] leading-relaxed">
                        {activeReport.summary.priority_focus}
                      </p>
                    </div>

                    <div className="lg:col-span-5 grid grid-cols-4 gap-2 font-mono tabular-nums border-t lg:border-t-0 lg:border-l border-[#e7dac9] pt-3.5 lg:pt-0 lg:pl-6">
                      <div>
                        <div className="text-[11px] text-[#5c534a]">Reps</div>
                        <div className="text-xl sm:text-2xl font-bold text-[#1c1917]">
                          {activeReport.summary.reps_detected}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#385200]">Meets</div>
                        <div className="text-xl sm:text-2xl font-bold text-[#385200]">
                          {activeReport.summary.meets}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#9f3e23]">Does not meet</div>
                        <div className="text-xl sm:text-2xl font-bold text-[#9f3e23]">
                          {activeReport.summary.does_not_meet}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#5c534a]">Cannot assess</div>
                        <div className="text-xl sm:text-2xl font-bold text-[#5c534a]">
                          {activeReport.summary.cannot_assess}
                        </div>
                      </div>
                    </div>
                  </div>
                </section>

                {/* Main Split: Synchronized Video Player | Per-Rep Findings */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
                  <div className="xl:col-span-7 space-y-4">
                    <AnnotatedVideoPlayer
                      observations={activeObservations}
                      videoObjectUrl={videoObjectUrl}
                      repetitions={activeReport.repetitions}
                      seekTargetS={seekTargetS}
                      activeRepId={currentRepReport?.rep_id ?? null}
                      onSelectRep={(repId) => setActiveRepId(repId)}
                    />

                    {framingWarnings.length > 0 && (
                      <div className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4 space-y-2">
                        <h3 className="font-display text-sm font-semibold text-[#1c1917]">
                          Camera & Tracking Notes
                        </h3>
                        <ul className="space-y-1.5 text-xs text-[#9f3e23]">
                          {framingWarnings.map((w, i) => (
                            <li key={i} className="flex items-start gap-2">
                              <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                              <span>{w}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>

                  {/* Right Column: Rep Selector + Per-Rep Findings */}
                  <div className="xl:col-span-5 space-y-4">
                    {/* Always show detected rep segments with clickable Start / Bottom / End seek */}
                    <div className="flex items-center gap-2 overflow-x-auto no-scrollbar snap-x pb-1">
                      {activeReport.repetitions.map((rep) => {
                        const selected = currentRepReport?.rep_id === rep.rep_id;
                        return (
                          <div
                            key={rep.rep_id}
                            className={`snap-start shrink-0 rounded-xl md:rounded-md px-3.5 py-2 border transition-colors ${
                              selected
                                ? 'bg-[#141210] text-[#f2e8dc] border-[#141210]'
                                : 'bg-[#faf5ee] text-[#1c1917] border-[#d4c4b0]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setActiveRepId(rep.rep_id);
                                jumpToTimestamp(rep.bottom_time_s);
                              }}
                              className="text-left block w-full"
                            >
                              <div className="font-mono text-xs font-semibold">
                                {rep.rep_id.replace('rep_', 'Rep ')}
                              </div>
                              <div
                                className={`font-mono text-[11px] tabular-nums mt-0.5 ${
                                  selected ? 'text-[#b6ff2e]' : 'text-[#5c534a]'
                                }`}
                              >
                                {formatTime(rep.start_time_s)} → {formatTime(rep.bottom_time_s)} →{' '}
                                {formatTime(rep.end_time_s)}
                              </div>
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    {/* Status Filter */}
                    <div className="flex items-center gap-1 overflow-x-auto no-scrollbar rounded-xl md:rounded-md bg-[#e7dac9] p-1 text-xs">
                      {(
                        [
                          { id: 'ALL', label: 'All' },
                          { id: 'Meets standard', label: 'Meets standard' },
                          { id: 'Does not meet standard', label: 'Does not meet' },
                          { id: 'Cannot assess', label: 'Cannot assess' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setStatusFilter(opt.id)}
                          className={`min-h-[36px] md:min-h-[30px] px-3 rounded-lg md:rounded font-medium transition-colors whitespace-nowrap shrink-0 ${
                            statusFilter === opt.id
                              ? 'bg-[#faf5ee] text-[#1c1917]'
                              : 'text-[#5c534a] hover:text-[#1c1917]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {/* Side-View Findings */}
                    <div className="space-y-3 xl:max-h-[640px] xl:overflow-y-auto xl:pr-1">
                      {primaryFindings.length === 0 ? (
                        <div className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-6 text-center text-sm text-[#5c534a]">
                          No findings match this filter.
                        </div>
                      ) : (
                        primaryFindings.map((finding) => (
                          <article
                            key={`${finding.repetition_id}-${finding.criterion_id}`}
                            onClick={() => jumpToFinding(finding)}
                            className="cursor-pointer rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] hover:border-[#c15334]/60 p-4 space-y-2.5 transition-colors"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <h4 className="font-display text-base font-semibold text-[#1c1917]">
                                  {finding.criterion_name}
                                </h4>
                                <div className="text-xs font-mono text-[#5c534a] mt-0.5">
                                  {finding.source_reference}
                                </div>
                              </div>
                              <StatusDisplay status={finding.status} />
                            </div>

                            <p className="text-sm text-[#352f2a] leading-relaxed">
                              {finding.explanation}
                            </p>

                            {finding.status === 'Cannot assess' && finding.uncertainty_reason && (
                              <p className="text-xs font-mono text-[#7a6453] bg-[#f2e8dc] rounded px-2.5 py-1.5">
                                Uncertainty: {finding.uncertainty_reason}
                              </p>
                            )}

                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2.5 border-t border-[#e7dac9]">
                              <p className="text-xs text-[#4a423b]">
                                <strong className="text-[#1c1917]">Cue:</strong>{' '}
                                {finding.actionable_feedback}
                              </p>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  jumpToFinding(finding);
                                }}
                                className="min-h-[40px] sm:min-h-[30px] inline-flex items-center justify-center rounded-xl md:rounded-md bg-[#f2e8dc] sm:bg-transparent px-3 sm:px-0 font-mono text-xs font-semibold text-[#9f3e23] active:scale-[0.98] sm:hover:underline whitespace-nowrap shrink-0"
                              >
                                Jump to {formatTime(finding.timestamp_frame.timestamp_s)}
                              </button>
                            </div>
                          </article>
                        ))
                      )}

                      {/* Collapsible Non-Side-View Criteria (Cannot assess) */}
                      {nonSideViewFindings.length > 0 && (
                        <div className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee]/70 overflow-hidden">
                          <button
                            type="button"
                            onClick={() => setShowUnobservable((v) => !v)}
                            className="w-full min-h-[44px] flex items-center justify-between gap-2 px-4 py-2.5 text-xs font-medium text-[#5c534a] hover:text-[#1c1917] transition-colors"
                          >
                            <span>
                              Cannot assess from side view ({nonSideViewFindings.length})
                            </span>
                            {showUnobservable ? (
                              <ChevronUp className="h-4 w-4 shrink-0" />
                            ) : (
                              <ChevronDown className="h-4 w-4 shrink-0" />
                            )}
                          </button>

                          {showUnobservable && (
                            <div className="divide-y divide-[#e7dac9] border-t border-[#e7dac9] px-4">
                              {nonSideViewFindings.map((finding) => (
                                <div key={finding.criterion_id} className="py-3 space-y-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-sm font-medium text-[#1c1917]">
                                      {finding.criterion_name}
                                    </span>
                                    <span className="text-[11px] font-mono text-[#5c534a] shrink-0">
                                      Cannot assess
                                    </span>
                                  </div>
                                  <div className="text-[11px] font-mono text-[#9f3e23]">
                                    {finding.source_reference}
                                  </div>
                                  <p className="text-xs text-[#5c534a] leading-relaxed">
                                    {finding.uncertainty_reason || finding.actionable_feedback}
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 2: ANALYSIS HISTORY                                           */}
        {/* ================================================================= */}
        {activeTab === 'history' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-[#d4c4b0]">
              <div>
                <h2 className="font-display text-2xl font-bold text-[#1c1917]">
                  Saved Analyses
                </h2>
                <p className="text-sm text-[#5c534a] mt-1">
                  Review your previous squat checks or remove stored sessions.
                </p>
              </div>
            </div>

            {loadingHistory ? (
              <div className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-8 text-center text-sm text-[#5c534a]">
                Loading your analysis history...
              </div>
            ) : history.length === 0 ? (
              <div className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-10 text-center space-y-3">
                <History className="h-8 w-8 text-[#c15334] mx-auto" />
                <p className="text-sm text-[#5c534a]">
                  No analyses saved yet. Upload an MP4 or MOV squat video from the Analyze tab.
                </p>
              </div>
            ) : (
              <>
                <div className="space-y-3 md:hidden">
                  {history.map((item) => (
                    <div
                      key={item.analysisId}
                      className="rounded-2xl border border-[#d4c4b0] bg-[#faf5ee] p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-medium text-sm text-[#1c1917] truncate">
                            {item.filename}
                          </div>
                          <div className="font-mono text-[11px] text-[#5c534a] mt-0.5">
                            {new Date(item.createdAt).toLocaleDateString()} · v{item.skillVersion}
                          </div>
                        </div>
                        <span
                          className={`font-mono text-xs font-semibold shrink-0 ${
                            item.status === 'completed' ? 'text-[#385200]' : 'text-[#9f3e23]'
                          }`}
                        >
                          {item.status === 'completed' ? 'Completed' : 'Failed'}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-xs font-mono tabular-nums text-[#5c534a] border-t border-[#e7dac9] pt-2.5">
                        <span>{item.repsDetected} reps</span>
                        <span>
                          <strong className="text-[#385200]">{item.meetsCount} meets</strong> ·{' '}
                          <strong className="text-[#9f3e23]">{item.doesNotMeetCount} fails</strong> ·{' '}
                          <span>{item.cannotAssessCount} N/A</span>
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        {item.status === 'completed' && (
                          <button
                            type="button"
                            onClick={() => handleLoadSavedAnalysis(item.analysisId)}
                            className="min-h-[44px] rounded-xl bg-[#141210] text-xs font-medium text-[#b6ff2e] active:scale-[0.98]"
                          >
                            View
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteSavedAnalysis(item.analysisId)}
                          className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#c15334]/40 text-xs font-medium text-[#9f3e23] active:scale-[0.98]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block overflow-x-auto rounded-lg border border-[#d4c4b0] bg-[#faf5ee]">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-[#d4c4b0] bg-[#e7dac9]/60 text-xs font-mono text-[#4a423b]">
                        <th className="py-3 px-4 font-semibold">Recording</th>
                        <th className="py-3 px-4 font-semibold">Status</th>
                        <th className="py-3 px-4 font-semibold text-right">Reps</th>
                        <th className="py-3 px-4 font-semibold text-right">
                          Meets / Does Not Meet / Cannot Assess
                        </th>
                        <th className="py-3 px-4 font-semibold">Date</th>
                        <th className="py-3 px-4 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#e7dac9]">
                      {history.map((item) => (
                        <tr key={item.analysisId} className="hover:bg-[#f2e8dc]/60">
                          <td className="py-3 px-4">
                            <div className="font-medium text-[#1c1917]">{item.filename}</div>
                            <div className="font-mono text-[11px] text-[#5c534a]">
                              Skill v{item.skillVersion}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono text-xs">
                            <span
                              className={
                                item.status === 'completed'
                                  ? 'text-[#385200] font-semibold'
                                  : 'text-[#9f3e23] font-semibold'
                              }
                            >
                              {item.status === 'completed' ? 'Completed' : 'Failed'}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-right tabular-nums">
                            {item.repsDetected}
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-right tabular-nums">
                            <span className="text-[#385200]">{item.meetsCount}</span> /{' '}
                            <span className="text-[#9f3e23]">{item.doesNotMeetCount}</span> /{' '}
                            <span className="text-[#5c534a]">{item.cannotAssessCount}</span>
                          </td>
                          <td className="py-3 px-4 font-mono text-xs text-[#5c534a] whitespace-nowrap">
                            {new Date(item.createdAt).toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap space-x-3">
                            {item.status === 'completed' && (
                              <button
                                type="button"
                                onClick={() => handleLoadSavedAnalysis(item.analysisId)}
                                className="text-xs font-medium text-[#1c1917] hover:text-[#9f3e23] hover:underline"
                              >
                                View
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteSavedAnalysis(item.analysisId)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-[#9f3e23] hover:underline"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Delete</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* Account Deletion */}
            <div className="rounded-2xl md:rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h3 className="font-display text-sm font-semibold text-[#1c1917]">
                  Delete account & saved data
                </h3>
                <p className="text-xs text-[#5c534a] max-w-[60ch]">
                  Permanently removes your profile and all saved squat analyses.
                </p>
              </div>
              {!confirmDeleteAccount ? (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteAccount(true)}
                  className="min-h-[44px] rounded-xl md:rounded-md border border-[#c15334]/50 px-4 py-2 text-xs font-medium text-[#9f3e23] hover:bg-[#c15334]/10 transition-colors whitespace-nowrap shrink-0"
                >
                  Delete My Account
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDeleteAccount}
                    className="min-h-[44px] rounded-xl md:rounded-md bg-[#9f3e23] px-4 py-2 text-xs font-medium text-[#faf5ee] hover:bg-[#7f301a] whitespace-nowrap"
                  >
                    Confirm Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteAccount(false)}
                    className="min-h-[44px] rounded-xl md:rounded-md border border-[#d4c4b0] px-3 py-2 text-xs text-[#5c534a]"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* ================================================================= */}
      {/* INSPECT ANALYSIS JSON DRAWER (PRD FR-10, Exact 15-Field Audit)    */}
      {/* ================================================================= */}
      {showJsonDrawer && activeReport && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#141210]/65 backdrop-blur-xs"
          onClick={() => setShowJsonDrawer(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex h-full w-full max-w-2xl flex-col bg-[#141210] text-[#f2e8dc] border-l border-[#f2e8dc]/15 shadow-2xl"
          >
            <div className="flex items-center justify-between gap-4 border-b border-[#f2e8dc]/15 px-5 py-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#f2e8dc]">
                  Inspect Analysis JSON
                </h2>
                <p className="font-mono text-xs text-[#9e9184] mt-0.5">
                  {activeReport.analysis_id} · skill v{activeReport.skill_version} · 15-field audit
                  schema
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowJsonDrawer(false)}
                aria-label="Close JSON drawer"
                className="h-9 w-9 inline-flex items-center justify-center rounded-lg bg-[#f2e8dc]/10 text-[#f2e8dc] hover:bg-[#f2e8dc]/20"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#f2e8dc]/15 px-5 py-3 bg-[#1b1815]">
              <div className="flex items-center rounded-lg bg-[#f2e8dc]/10 p-1 font-mono text-xs">
                <button
                  type="button"
                  onClick={() => setJsonViewMode('findings_15')}
                  className={`px-3 py-1.5 rounded-md transition-colors ${
                    jsonViewMode === 'findings_15'
                      ? 'bg-[#b6ff2e] text-[#141210] font-semibold'
                      : 'text-[#d4c4b0] hover:text-white'
                  }`}
                >
                  15-Field Findings ({activeReport.repetitions.flatMap((r) => r.findings).length})
                </button>
                <button
                  type="button"
                  onClick={() => setJsonViewMode('full_report')}
                  className={`px-3 py-1.5 rounded-md transition-colors ${
                    jsonViewMode === 'full_report'
                      ? 'bg-[#b6ff2e] text-[#141210] font-semibold'
                      : 'text-[#d4c4b0] hover:text-white'
                  }`}
                >
                  Full Analysis Report
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyJson}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#b6ff2e] px-3 py-1.5 font-mono text-xs font-semibold text-[#141210] hover:bg-[#c8ff62]"
                >
                  {jsonCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{jsonCopied ? 'Copied' : 'Copy JSON'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadJson}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#f2e8dc]/20 px-3 py-1.5 font-mono text-xs text-[#f2e8dc] hover:bg-[#f2e8dc]/10"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download</span>
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto p-5">
              <pre className="font-mono text-xs leading-relaxed text-[#f2e8dc]/90 whitespace-pre-wrap break-words">
                {formattedAuditJson}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Primary mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[#d4c4b0] bg-[#faf5ee]/95 backdrop-blur-md pb-safe"
      >
        <div className="grid grid-cols-2">
          <button
            type="button"
            onClick={() => setActiveTab('workspace')}
            className={`min-h-[56px] flex flex-col items-center justify-center gap-1 text-[11px] font-medium ${
              activeTab === 'workspace' ? 'text-[#9f3e23]' : 'text-[#5c534a]'
            }`}
          >
            <Activity className="h-5 w-5" />
            <span>Analyze</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`min-h-[56px] flex flex-col items-center justify-center gap-1 text-[11px] font-medium ${
              activeTab === 'history' ? 'text-[#9f3e23]' : 'text-[#5c534a]'
            }`}
          >
            <History className="h-5 w-5" />
            <span>History</span>
          </button>
        </div>
      </nav>

      {/* Mobile Upload / Demo Action Sheet */}
      {showMobileSheet && (
        <div
          className="md:hidden fixed inset-0 z-50 flex items-end bg-[#141210]/60 backdrop-blur-xs"
          onClick={() => setShowMobileSheet(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full rounded-t-3xl bg-[#faf5ee] border-t border-[#d4c4b0] p-5 pb-safe space-y-3"
          >
            <div className="flex items-center justify-between pb-2 border-b border-[#e7dac9]">
              <h3 className="font-display text-base font-bold text-[#1c1917]">
                Choose Squat Video
              </h3>
              <button
                type="button"
                onClick={() => setShowMobileSheet(false)}
                className="h-9 w-9 inline-flex items-center justify-center rounded-full bg-[#e7dac9] text-[#1c1917]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#a84427] text-sm font-medium text-[#faf5ee]"
            >
              <Upload className="h-4 w-4" />
              <span>Upload MP4 / MOV from Library</span>
            </button>
            <button
              type="button"
              onClick={handleRunReferenceVideo}
              className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-[#d4c4b0] bg-[#f2e8dc] text-sm font-medium text-[#1c1917]"
            >
              <PlayCircle className="h-4 w-4 text-[#385200]" />
              <span>Analyze Reference Squat Video</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { CheckCircle2, Play, RefreshCw, XCircle } from 'lucide-react';
import { apiClient, type AnalyticsOverview } from '../lib/apiClient.ts';
import {
  runAutomatedVerificationSuite,
  type VerificationTestResult,
} from '../lib/verificationSuite.ts';

export function EvaluationAuditView() {
  const [analytics, setAnalytics] = useState<AnalyticsOverview | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(true);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<VerificationTestResult[]>(() =>
    runAutomatedVerificationSuite()
  );

  async function loadAnalytics() {
    setLoadingAnalytics(true);
    setAnalyticsError(null);
    try {
      const data = await apiClient.getAnalytics();
      setAnalytics(data);
    } catch (err) {
      setAnalyticsError(err instanceof Error ? err.message : 'Unable to load analytics.');
    } finally {
      setLoadingAnalytics(false);
    }
  }

  useEffect(() => {
    loadAnalytics();
  }, []);

  const passedTests = testResults.filter((t) => t.passed).length;

  return (
    <div className="space-y-10">
      {/* Section 1: Live PostgreSQL Analytics (PRD §13) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-[#d4c4b0]">
          <div>
            <p className="text-xs font-mono text-[#9f3e23]">01. Account Analytics & Confidence Distribution</p>
            <h2 className="font-display text-2xl font-bold text-[#1c1917] mt-1">
              Processing telemetry & Cannot assess breakdown
            </h2>
          </div>

          <button
            type="button"
            onClick={loadAnalytics}
            disabled={loadingAnalytics}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#d4c4b0] bg-[#faf5ee] px-3 py-1.5 text-xs font-medium text-[#1c1917] hover:bg-[#e7dac9] transition-colors"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingAnalytics ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {analyticsError && (
          <div className="rounded-md border border-[#c15334]/40 bg-[#c15334]/10 px-4 py-3 text-sm text-[#9f3e23]">
            {analyticsError}
          </div>
        )}

        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4">
            <div className="text-xs font-mono text-[#5c534a]">Completion Rate</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-[#1c1917] tabular-nums">
              {analytics ? `${analytics.completionRate}%` : '—'}
            </div>
            <div className="mt-1 text-xs text-[#5c534a] font-mono tabular-nums">
              {analytics ? `${analytics.completedRuns}/${analytics.totalRuns} runs` : 'Loading'}
            </div>
          </div>

          <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4">
            <div className="text-xs font-mono text-[#5c534a]">Median Analysis Time</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-[#1c1917] tabular-nums">
              {analytics && analytics.medianAnalysisMs > 0
                ? `${(analytics.medianAnalysisMs / 1000).toFixed(2)}s`
                : '—'}
            </div>
            <div className="mt-1 text-xs text-[#5c534a]">Per evaluated clip</div>
          </div>

          <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4">
            <div className="text-xs font-mono text-[#5c534a]">Mean Pose Confidence</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-[#1c1917] tabular-nums">
              {analytics ? `${Math.round(analytics.meanPoseConfidence * 100)}%` : '—'}
            </div>
            <div className="mt-1 text-xs text-[#5c534a]">Hip/knee/shoulder/ankle</div>
          </div>

          <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4">
            <div className="text-xs font-mono text-[#5c534a]">Mean Bar Confidence</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-[#1c1917] tabular-nums">
              {analytics ? `${Math.round(analytics.meanBarConfidence * 100)}%` : '—'}
            </div>
            <div className="mt-1 text-xs text-[#5c534a]">Plate/sleeve tracker</div>
          </div>

          <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4">
            <div className="text-xs font-mono text-[#5c534a]">Cannot Assess Rate</div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-[#9f3e23] tabular-nums">
              {analytics ? `${analytics.cannotAssessRate}%` : '—'}
            </div>
            <div className="mt-1 text-xs text-[#5c534a] font-mono tabular-nums">
              {analytics ? `${analytics.totalFindings} total findings` : 'Loading'}
            </div>
          </div>
        </div>

        {analytics && analytics.cannotAssessBreakdown.length > 0 && (
          <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-5">
            <h3 className="font-display text-sm font-semibold text-[#1c1917] mb-3">
              Reasons for Cannot Assess across stored analyses
            </h3>
            <div className="space-y-2.5">
              {analytics.cannotAssessBreakdown.map((item) => (
                <div
                  key={item.reason}
                  className="flex items-center justify-between gap-4 text-sm border-b border-[#e7dac9] pb-2 last:border-b-0 last:pb-0"
                >
                  <span className="text-[#4a423b]">{item.reason}</span>
                  <span className="font-mono text-xs font-semibold text-[#1c1917] tabular-nums">
                    {item.count} finding(s)
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Section 2: Automated Verification Suite (PRD §9) */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-4 border-b border-[#d4c4b0]">
          <div>
            <p className="text-xs font-mono text-[#9f3e23]">02. Automated Verification Suite</p>
            <h2 className="font-display text-2xl font-bold text-[#1c1917] mt-1">
              Geometry, segmentation, determinism & schema checks
            </h2>
          </div>

          <div className="flex items-center gap-4">
            <span className="font-mono text-xs text-[#385200] font-semibold tabular-nums">
              {passedTests}/{testResults.length} assertions passing
            </span>
            <button
              type="button"
              onClick={() => setTestResults(runAutomatedVerificationSuite())}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#141210] px-3.5 py-2 text-xs font-medium text-[#b6ff2e] hover:bg-[#2a2521] transition-colors"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Re-run Tests</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-[#d4c4b0] bg-[#faf5ee]">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#d4c4b0] bg-[#e7dac9]/60 text-xs font-mono text-[#4a423b]">
                <th className="py-2.5 px-4 font-semibold">Status</th>
                <th className="py-2.5 px-4 font-semibold">Category</th>
                <th className="py-2.5 px-4 font-semibold">Assertion</th>
                <th className="py-2.5 px-4 font-semibold">Observed Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#e7dac9]">
              {testResults.map((t) => (
                <tr key={t.id} className="hover:bg-[#f2e8dc]/60">
                  <td className="py-3 px-4 whitespace-nowrap">
                    {t.passed ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-[#385200]">
                        <CheckCircle2 className="h-4 w-4" />
                        <span>PASS</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-[#9f3e23]">
                        <XCircle className="h-4 w-4" />
                        <span>FAIL</span>
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-[#5c534a] whitespace-nowrap">
                    {t.category}
                  </td>
                  <td className="py-3 px-4 font-medium text-[#1c1917]">{t.name}</td>
                  <td className="py-3 px-4 font-mono text-xs text-[#5c534a]">{t.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 3: Architecture, Trade-Offs, Cost & AI Usage Notes (PRD §14) */}
      <section className="space-y-4">
        <div className="pb-4 border-b border-[#d4c4b0]">
          <p className="text-xs font-mono text-[#9f3e23]">03. Delivery Notes & Engineering Audit</p>
          <h2 className="font-display text-2xl font-bold text-[#1c1917] mt-1">
            Architecture, trade-offs, licenses & AI usage record
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-5 space-y-3 text-sm">
            <h3 className="font-display text-base font-semibold text-[#1c1917]">
              Pipeline Architecture & Cost Profile
            </h3>
            <p className="text-[#4a423b] leading-relaxed">
              Frame extraction and MediaPipe Pose Landmarker (`pose_landmarker_lite.task`, Apache 2.0)
              execute directly in the browser via WebAssembly/WebGL so raw user video stays private
              on-device while achieving ~0.00 USD GPU inference cost per clip. Structured landmark
              tracks, barbell sleeve coordinates, and quality telemetry are submitted over authenticated
              Bearer sessions to Express + Cloud SQL PostgreSQL.
            </p>
            <p className="text-[#4a423b] leading-relaxed">
              The deterministic rule engine evaluates the externalized YAML skill (`barbell_squat_side_view`)
              before optional server-side `gemini-4-hydrogen` structured JSON verbalization (~&lt;$0.001
              per video). Every Gemini response is cross-checked against deterministic statuses; any
              conflict is rejected in favor of the rule engine.
            </p>
          </div>

          <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-5 space-y-3 text-sm">
            <h3 className="font-display text-base font-semibold text-[#1c1917]">
              Known Trade-Offs & Limitations
            </h3>
            <ul className="space-y-2 text-[#4a423b] list-disc pl-4">
              <li>
                <strong>Barbell tracking fragility:</strong> Matte black plates overlapping dark racks
                reduce sleeve contrast; rather than inferring bar position from shoulders, continuity
                below 65% transparently falls back to <em>Cannot assess</em>.
              </li>
              <li>
                <strong>Anatomical landmark proxy:</strong> MediaPipe hip and knee joints estimate the
                hip crease and top of patella; users should visually verify the bottom frame line.
              </li>
              <li>
                <strong>Single-camera perspective:</strong> Side-view clips cannot measure stance width,
                toe angle, or medial knee tracking without fabricating geometry.
              </li>
              <li>
                <strong>Email delivery in preview:</strong> Supports Resend SMTP when `RESEND_API_KEY` is
                configured, with an explicit prototype preview delivery notice when unconfigured.
              </li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}

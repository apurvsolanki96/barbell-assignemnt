import React, { useMemo, useState } from 'react';
import { Check, RefreshCw, RotateCcw, Save, SlidersHorizontal } from 'lucide-react';
import { apiClient, type SkillRevision } from '../lib/apiClient.ts';
import {
  DEFAULT_SQUAT_SKILL_JSON,
  parseAndValidateSkillJson,
} from '../skills/defaultSquatSkill.ts';
import type { AnalysisReport, PipelineObservations } from '../types/assessment.ts';

interface SkillEditorViewProps {
  activeSkillJson: string;
  revisions: SkillRevision[];
  currentAnalysisId: string | null;
  currentFilename: string | null;
  onSkillUpdated: (json: string, revisions: SkillRevision[]) => void;
  onReEvaluated: (result: {
    analysisId: string;
    report: AnalysisReport;
    observations: PipelineObservations;
  }) => void;
}

export function SkillEditorView({
  activeSkillJson,
  revisions,
  currentAnalysisId,
  currentFilename,
  onSkillUpdated,
  onReEvaluated,
}: SkillEditorViewProps) {
  const [draftJson, setDraftJson] = useState(activeSkillJson);
  const [saving, setSaving] = useState(false);
  const [reEvaluating, setReEvaluating] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [diffSummary, setDiffSummary] = useState<{
    previousSkillVersion: string;
    newSkillVersion: string;
    changedFindings: Array<{
      repId: string;
      criterionId: string;
      criterionName: string;
      previousStatus: string;
      newStatus: string;
    }>;
  } | null>(null);

  const validation = useMemo(() => parseAndValidateSkillJson(draftJson), [draftJson]);

  function applyDemoRuleMutation() {
    setErrorMessage(null);
    setStatusMessage(null);
    const parsed = JSON.parse(DEFAULT_SQUAT_SKILL_JSON);
    parsed.skill_version = '1.1.1-demo';
    const backAngle = parsed.criteria.find(
      (c: { criterion_id: string }) => c.criterion_id === 'back_angle'
    );
    if (backAngle) {
      backAngle.enforce_pass_fail = true;
      backAngle.parameters.custom_min_deg = 46;
      backAngle.parameters.custom_max_deg = 55;
    }
    setDraftJson(JSON.stringify(parsed, null, 2));
    setStatusMessage('Loaded live demo mutation v1.1.1-demo in JSON editor.');
  }

  function resetToReferenceDefault() {
    setDraftJson(DEFAULT_SQUAT_SKILL_JSON);
    setDiffSummary(null);
    setErrorMessage(null);
    setStatusMessage('Restored squat_assessment_skill.json v1.1.0.');
  }

  async function handleSaveRevision() {
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await apiClient.saveSkill(draftJson);
      const { revisions: updated } = await apiClient.getSkills();
      onSkillUpdated(draftJson, updated);
      setStatusMessage(`Saved skill revision v${validation.skill.skill_version}.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to save skill revision.');
    } finally {
      setSaving(false);
    }
  }

  async function handleReEvaluateCurrent() {
    if (!currentAnalysisId) {
      setErrorMessage('Load or run an analysis first to re-evaluate against this skill.');
      return;
    }
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }
    setReEvaluating(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiClient.reEvaluateAnalysis(currentAnalysisId, draftJson, false);
      setDiffSummary({
        previousSkillVersion: res.previousSkillVersion,
        newSkillVersion: res.newSkillVersion,
        changedFindings: res.changedFindings,
      });
      onReEvaluated({
        analysisId: res.analysisId,
        report: res.report,
        observations: res.observations,
      });
      setStatusMessage(
        `Re-evaluated deterministically under skill v${res.newSkillVersion}.`
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Re-evaluation failed.');
    } finally {
      setReEvaluating(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-[#d4c4b0]">
        <div>
          <p className="text-xs font-mono text-[#9f3e23]">Externalized Versioned Rule File</p>
          <h2 className="font-display text-2xl font-bold text-[#1c1917] mt-1">
            squat_assessment_skill.json Editor
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={applyDemoRuleMutation}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#d4c4b0] bg-[#faf5ee] px-3.5 py-2 text-xs font-medium text-[#1c1917] hover:bg-[#e7dac9]"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-[#c15334]" />
            <span>Try Rule Mutation (v1.1.1)</span>
          </button>

          <button
            type="button"
            onClick={resetToReferenceDefault}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#d4c4b0] bg-[#faf5ee] px-3 py-2 text-xs font-medium text-[#5c534a] hover:text-[#1c1917]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset v1.1.0</span>
          </button>
        </div>
      </div>

      {errorMessage && (
        <div role="alert" className="rounded-md border border-[#c15334]/40 bg-[#c15334]/10 px-4 py-3 text-sm text-[#9f3e23]">
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div className="rounded-md border border-[#385200]/30 bg-[#b6ff2e]/25 px-4 py-3 text-sm text-[#1c1917]">
          {statusMessage}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-3">
          <div className="flex items-center justify-between text-xs font-mono">
            <span className="text-[#5c534a]">
              {validation.ok
                ? `${validation.skill.skill_id} v${validation.skill.skill_version} · ${validation.skill.criteria.length} criteria`
                : validation.error}
            </span>
            <span className={validation.ok ? 'text-[#385200] font-semibold' : 'text-[#9f3e23] font-semibold'}>
              {validation.ok ? 'Valid JSON' : 'Invalid JSON'}
            </span>
          </div>

          <textarea
            value={draftJson}
            onChange={(e) => setDraftJson(e.target.value)}
            spellCheck={false}
            aria-label="Versioned squat assessment skill JSON"
            className="w-full h-[520px] rounded-lg border border-[#d4c4b0] bg-[#141210] p-4 font-mono text-xs leading-relaxed text-[#f2e8dc] focus:border-[#b6ff2e] focus:outline-none"
          />

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={!validation.ok || saving}
              onClick={handleSaveRevision}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#141210] px-4 py-2 text-sm font-medium text-[#b6ff2e] hover:bg-[#2a2521] disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              <span>{saving ? 'Saving...' : 'Save Skill Revision'}</span>
            </button>

            <button
              type="button"
              disabled={!validation.ok || !currentAnalysisId || reEvaluating}
              onClick={handleReEvaluateCurrent}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#a84427] px-4 py-2 text-sm font-medium text-[#faf5ee] hover:bg-[#8f381f] disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${reEvaluating ? 'animate-spin' : ''}`} />
              <span>
                {reEvaluating
                  ? 'Re-evaluating...'
                  : currentFilename
                    ? `Re-run on ${currentFilename}`
                    : 'Re-run on Active Analysis'}
              </span>
            </button>
          </div>
        </div>

        <div className="lg:col-span-4 space-y-6">
          {diffSummary && (
            <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-[#e7dac9] pb-2.5">
                <h3 className="font-display text-sm font-semibold text-[#1c1917]">
                  Re-Evaluation Diff
                </h3>
                <span className="font-mono text-xs text-[#9f3e23]">
                  v{diffSummary.previousSkillVersion} → v{diffSummary.newSkillVersion}
                </span>
              </div>
              {diffSummary.changedFindings.length === 0 ? (
                <p className="text-xs text-[#5c534a]">No criterion status changed.</p>
              ) : (
                <ul className="space-y-2.5 text-xs">
                  {diffSummary.changedFindings.map((item) => (
                    <li key={`${item.repId}-${item.criterionId}`}>
                      <div className="font-medium text-[#1c1917]">
                        {item.repId} · {item.criterionName}
                      </div>
                      <div className="font-mono text-[11px] text-[#5c534a]">
                        {item.previousStatus} →{' '}
                        <span className="text-[#9f3e23] font-semibold">{item.newStatus}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="rounded-lg border border-[#d4c4b0] bg-[#faf5ee] p-4 space-y-3">
            <h3 className="font-display text-sm font-semibold text-[#1c1917] border-b border-[#e7dac9] pb-2.5">
              Saved Skill Revisions
            </h3>
            {revisions.length === 0 ? (
              <p className="text-xs text-[#5c534a]">Using external squat_assessment_skill.json v1.1.0.</p>
            ) : (
              <ul className="divide-y divide-[#e7dac9]">
                {revisions.map((rev) => (
                  <li key={rev.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-mono font-medium text-[#1c1917]">
                        <span>v{rev.version}</span>
                        {rev.isActive && <Check className="h-3.5 w-3.5 text-[#385200]" />}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDraftJson(rev.yamlContent)}
                      className="text-xs font-medium text-[#9f3e23] hover:underline"
                    >
                      Load
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

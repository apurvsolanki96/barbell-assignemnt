import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { AnalysisReport } from '../types/assessment.ts';

const SYSTEM_INSTRUCTION = `You are the Evidence-Grounded Squat Assessment Narrator. Your ONLY job is to turn already-evaluated deterministic side-view barbell squat findings into concise coaching prose.

Rules you MUST obey:
1. Deterministic rule outcomes in the input JSON are 100% authoritative. NEVER change, override, or contradict any finding's status ("Meets standard", "Does not meet standard", or "Cannot assess").
2. Preserve every source_reference citation accurately. Never invent thresholds, rules, or generic internet fitness advice.
3. Never invent landmarks, timestamps, measurements, confidence values, or real-world centimetre conversions.
4. Distinguish tracked estimates from anatomical ground truth (e.g. "At 00:02.20, the tracked hip estimate appears below the tracked patella level").
5. Keep every explanation under three sentences and actionable_feedback to one clear, reference-supported cue.
6. Never diagnose injury, predict pain, or use absolute claims like "perfectly safe", "dangerous", or "injury-proof".`;

let sharedAi: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!sharedAi) {
    sharedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return sharedAi;
}

interface GeminiNarrativeOutput {
  priority_focus: string;
  findings: Array<{
    repetition_id: string;
    criterion_id: string;
    status: string;
    explanation: string;
    actionable_feedback: string;
  }>;
}

export async function groundNarrativeWithGemini(
  deterministicReport: AnalysisReport
): Promise<AnalysisReport> {
  const ai = getAiClient();
  if (!ai) {
    return {
      ...deterministicReport,
      narrative_grounding: {
        provider: 'deterministic_only',
        model: null,
        consistency_verified: true,
        conflict_notes: ['GEMINI_API_KEY not configured; using deterministic rule narratives.'],
      },
    };
  }

  const compactPayload = {
    analysis_id: deterministicReport.analysis_id,
    skill_version: deterministicReport.skill_version,
    summary: deterministicReport.summary,
    repetitions: deterministicReport.repetitions.map((rep) => ({
      rep_id: rep.rep_id,
      start_time_s: rep.start_time_s,
      bottom_time_s: rep.bottom_time_s,
      end_time_s: rep.end_time_s,
      findings: rep.findings.map((f) => ({
        repetition_id: f.repetition_id,
        criterion_id: f.criterion_id,
        criterion_name: f.criterion_name,
        source_reference: f.source_reference,
        status: f.status,
        timestamp_frame: f.timestamp_frame,
        observations: f.observations,
        measurements: f.measurements,
        confidence: f.confidence,
        uncertainty_reason: f.uncertainty_reason,
        deterministic_explanation: f.explanation,
        deterministic_feedback: f.actionable_feedback,
      })),
    })),
  };

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Convert these already-evaluated deterministic squat findings into concise explanations and single-cue actionable feedback without altering any status, measurement, or citation.\n\n${JSON.stringify(compactPayload)}`,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            priority_focus: {
              type: Type.STRING,
              description:
                'One concise sentence prioritizing the highest-confidence issue or confirmation from the deterministic findings.',
            },
            findings: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  repetition_id: { type: Type.STRING },
                  criterion_id: { type: Type.STRING },
                  status: { type: Type.STRING },
                  explanation: { type: Type.STRING },
                  actionable_feedback: { type: Type.STRING },
                },
              },
            },
          },
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      throw new Error('Empty response returned from Gemini narrative grounding.');
    }

    const parsed = JSON.parse(rawText) as GeminiNarrativeOutput;
    const conflictNotes: string[] = [];
    const lookup = new Map<string, GeminiNarrativeOutput['findings'][number]>();
    for (const item of parsed.findings ?? []) {
      lookup.set(`${item.repetition_id}::${item.criterion_id}`, item);
    }

    const updatedReps = deterministicReport.repetitions.map((rep) => ({
      ...rep,
      findings: rep.findings.map((finding) => {
        const key = `${finding.repetition_id}::${finding.criterion_id}`;
        const candidate = lookup.get(key);
        if (!candidate) return finding;

        // Deterministic status ALWAYS wins; LLM can never override pass/fail/cannot-assess
        if (candidate.status !== finding.status) {
          conflictNotes.push(
            `Status conflict intercepted on ${finding.repetition_id}/${finding.criterion_id} (LLM proposed "${candidate.status}", deterministic engine enforced "${finding.status}").`
          );
          return finding;
        }

        const safeExplanation =
          candidate.explanation && candidate.explanation.length >= 12 && candidate.explanation.length <= 420
            ? candidate.explanation.trim()
            : finding.explanation;
        const safeFeedback =
          candidate.actionable_feedback &&
          candidate.actionable_feedback.length >= 8 &&
          candidate.actionable_feedback.length <= 240
            ? candidate.actionable_feedback.trim()
            : finding.actionable_feedback;

        return {
          ...finding,
          explanation: safeExplanation,
          actionable_feedback: safeFeedback,
        };
      }),
    }));

    const priorityFocus =
      parsed.priority_focus && parsed.priority_focus.length >= 12 && parsed.priority_focus.length <= 320
        ? parsed.priority_focus.trim()
        : deterministicReport.summary.priority_focus;

    return {
      ...deterministicReport,
      summary: {
        ...deterministicReport.summary,
        priority_focus: priorityFocus,
      },
      repetitions: updatedReps,
      narrative_grounding: {
        provider: 'gemini_verified',
        model: 'gemini-4-hydrogen',
        consistency_verified: conflictNotes.length === 0,
        conflict_notes: conflictNotes,
      },
      verification_checks: [
        ...deterministicReport.verification_checks,
        {
          check: 'Narrative status matches deterministic rule status',
          passed: conflictNotes.length === 0,
          detail:
            conflictNotes.length === 0
              ? 'Gemini narrative verified 100% consistent with deterministic statuses.'
              : `${conflictNotes.length} status conflict(s) intercepted and overridden by deterministic engine.`,
        },
      ],
    };
  } catch (err) {
    console.error('Gemini narrative grounding error:', err);
    return {
      ...deterministicReport,
      narrative_grounding: {
        provider: 'deterministic_only',
        model: 'gemini-4-hydrogen',
        consistency_verified: true,
        conflict_notes: [
          `Narrative model unavailable (${err instanceof Error ? err.message : 'upstream error'}); deterministic grounded explanations retained.`,
        ],
      },
    };
  }
}

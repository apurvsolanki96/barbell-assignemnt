import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { AnalysisReport } from '../types/assessment.ts';

const SYSTEM_INSTRUCTION = `You are the Evidence-Grounded Squat Assessment Agent. Your task is to verbalize already-evaluated side-view barbell squat repetition findings strictly against the supplied, versioned squat skill and structured movement evidence.

Rules you MUST obey:
1. The deterministic rule outputs provided in the input JSON are authoritative. NEVER change, override, or contradict any finding's status (MEETS_STANDARD, DOES_NOT_MEET_STANDARD, or CANNOT_ASSESS).
2. Preserve every source citation and reference page/section accurately. Do not invent thresholds, requirements, or generic internet fitness rules.
3. Never invent landmarks, timestamps, measurements, confidence values, or real-world centimetre conversions.
4. Distinguish tracked estimates from anatomical ground truth (e.g. "The tracked hip estimate appears below the tracked knee/patella level at 00:02.20").
5. Keep every explanation under three sentences and actionable_feedback to one clear, reference-supported cue.
6. Never diagnose injury, claim medical safety, or use shaming or absolute words like "perfectly safe", "dangerous", "guaranteed", or "injury-proof".`;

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

  // Send compact validated findings ONLY (never raw video or unvalidated claims)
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
        timestamp_s: f.evidence.timestamp_s,
        observations: f.evidence.observations,
        measurements: f.evidence.measurements,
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
      contents: `Convert these validated deterministic squat assessment findings into concise, plain-language explanations and single-cue actionable feedback without altering any status, measurement, or citation.\n\n${JSON.stringify(compactPayload)}`,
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

        // Consistency check: deterministic rule engine ALWAYS wins if LLM status conflicts
        if (candidate.status !== finding.status) {
          conflictNotes.push(
            `Status conflict detected on ${finding.repetition_id}/${finding.criterion_id} (LLM proposed ${candidate.status}, deterministic engine enforced ${finding.status}). Deterministic outcome retained.`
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
              ? 'Gemini narrative verified 100% consistent with deterministic rule statuses.'
              : `${conflictNotes.length} status conflict(s) intercepted and overridden by deterministic rule engine.`,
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

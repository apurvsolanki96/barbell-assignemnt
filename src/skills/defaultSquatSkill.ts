import rawSkillData from '../../squat_assessment_skill.json' with { type: 'json' };
import { SkillDefinitionSchema, type SkillDefinition } from '../types/assessment.ts';

export const DEFAULT_SQUAT_SKILL_JSON = JSON.stringify(rawSkillData, null, 2);

export function parseAndValidateSkillJson(jsonText: string):
  | { ok: true; skill: SkillDefinition }
  | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(jsonText);
    const result = SkillDefinitionSchema.safeParse(parsed);
    if (!result.success) {
      const issues = result.error.issues
        .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
        .join('; ');
      return { ok: false, error: `Skill JSON validation failed: ${issues}` };
    }
    return { ok: true, skill: result.data };
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON syntax: ${err instanceof Error ? err.message : 'Unable to parse skill JSON'}`,
    };
  }
}

export function getDefaultSkill(): SkillDefinition {
  const result = SkillDefinitionSchema.safeParse(rawSkillData);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid squat_assessment_skill.json: ${issues}`);
  }
  return result.data;
}

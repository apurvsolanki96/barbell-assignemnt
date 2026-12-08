import YAML from 'yaml';
import { SkillDefinitionSchema, type SkillDefinition } from '../types/assessment.ts';

export const DEFAULT_SQUAT_SKILL_YAML = `skill_id: barbell_squat_side_view
version: "1.1.0"
name: "Side-View Barbell Squat Reference Skill"
reference_document: "Supplied 35-Page Barbell Squat Reference (Combined Assignment PDF pp. 4-38)"
disclaimer: "Technique assessment grounded strictly in the supplied barbell squat reference. This is not medical advice, injury prediction, or rehabilitation guidance."

# Prototype confidence gates (application engineering configuration, NOT reference requirements)
confidence_policy:
  policy_note: "Engineering confidence gates configured in application policy; not thresholds stated in the squat reference."
  reliable_min: 0.75
  estimated_min: 0.50
  bar_track_continuity_min: 0.65
  side_view_min: 0.65

criteria:
  - criterion_id: squat_depth
    criterion_name: "Squat depth (hip below patella)"
    enabled: true
    side_view_observability: assessable
    source:
      reference_page: "p.2; p.15"
      section: "Figure 2-1 & Supporting Depth Discussion"
      citation_label: "Reference p.2 / Figure 2-1; p.15"
    required_landmarks:
      - hip
      - knee
    requires_bar_track: false
    rule_summary: "At the bottom position, the hip crease / hip-joint estimate must descend below the level of the top of the patella. Do not substitute knee flexion angle alone."
    enforce_pass_fail: true
    parameters:
      # In normalized image coordinates (y increases downward), hip_y - knee_y >= min_drop_norm indicates hip below patella.
      min_hip_below_patella_norm: 0.005
    supported_cues:
      meets: "Maintain the same controlled descent to below-parallel depth on subsequent sets."
      does_not_meet: "Continue descending at the bottom until the hip crease visibly drops below the top of the patella."
      cannot_assess: "Record from an unobstructed side angle so the hip crease and knee remain visible at the bottom position."

  - criterion_id: bar_midfoot
    criterion_name: "Bar over midfoot & vertical path"
    enabled: true
    side_view_observability: assessable
    source:
      reference_page: "pp.8-11"
      section: "Figures 2-3 to 2-5"
      citation_label: "Reference pp.8-11 / Figures 2-3 to 2-5"
    required_landmarks:
      - ankle
      - heel
      - footIndex
    requires_bar_track: true
    rule_summary: "The barbell center should remain vertically aligned around the estimated midfoot throughout descent and ascent. Report deviation in normalized foot-length / pixel units without inventing real-world centimetre thresholds."
    enforce_pass_fail: true
    parameters:
      # Normalized to observed foot length (0.50 = within half a foot length of midfoot center, engineering observation band)
      max_deviation_foot_ratio: 0.65
    supported_cues:
      meets: "Keep balanced pressure over the whole foot to preserve this vertical bar track."
      does_not_meet: "Keep the bar balanced directly over the middle of the foot rather than drifting forward or backward during the rep."
      cannot_assess: "Ensure the entire foot and barbell sleeve remain clearly framed and unobstructed throughout the repetition."

  - criterion_id: back_angle_observation
    criterion_name: "Back angle (contextual observation)"
    enabled: true
    side_view_observability: contextual_observation
    source:
      reference_page: "pp.9-11; pp.22-23"
      section: "Back Angle & Torso Inclination Context"
      citation_label: "Reference pp.9-11; pp.22-23"
    required_landmarks:
      - shoulder
      - hip
    requires_bar_track: false
    rule_summary: "Measure torso-to-floor inclination at the bottom position. Reference treats ~45 degrees as a contextual teaching illustration depending on bar position and anthropometry, not a universal pass/fail threshold unless explicitly enabled in a custom skill revision."
    enforce_pass_fail: false
    parameters:
      contextual_reference_deg: 45
      custom_min_deg: 30
      custom_max_deg: 68
    supported_cues:
      meets: "Torso angle is recorded as a contextual observation consistent with individual leverage and bar placement."
      does_not_meet: "Set a consistent torso inclination early in the descent so the bar stays balanced over midfoot."
      cannot_assess: "Keep shoulder and hip landmarks clearly visible against a contrasting background to measure torso inclination."

  - criterion_id: hip_drive
    criterion_name: "Hip drive out of the bottom"
    enabled: true
    side_view_observability: partially_assessable
    source:
      reference_page: "pp.22-23"
      section: "Drive Up With the Hips"
      citation_label: "Reference pp.22-23"
    required_landmarks:
      - hip
      - shoulder
    requires_bar_track: false
    rule_summary: "During initial ascent out of the bottom position, hips should drive upward without excessive premature collapse of torso angle or stalled hip rise. Requires high tracking continuity; otherwise Cannot assess."
    enforce_pass_fail: true
    parameters:
      max_torso_collapse_deg: 12
      min_initial_hip_rise_norm: 0.015
    supported_cues:
      meets: "Continue initiating the ascent by driving the hips upward while holding torso angle steady."
      does_not_meet: "Drive the hips straight up out of the bottom while keeping the chest and back angle braced."
      cannot_assess: "Hip drive is temporally inferential and requires continuous, high-confidence hip and shoulder tracking through the bottom transition."

  - criterion_id: feet_flat
    criterion_name: "Feet flat on the floor"
    enabled: true
    side_view_observability: conditional
    source:
      reference_page: "p.22"
      section: "Balance & Foot Contact"
      citation_label: "Reference p.22"
    required_landmarks:
      - heel
      - footIndex
      - ankle
    requires_bar_track: false
    rule_summary: "Heel and forefoot should remain planted on the floor throughout the repetition. Assessable only when full foot and floor line are clearly visible."
    enforce_pass_fail: true
    parameters:
      max_heel_lift_norm: 0.018
    supported_cues:
      meets: "Foot contact appears stable across both heel and forefoot throughout the repetition."
      does_not_meet: "Keep weight balanced across the whole foot so neither the heel nor toes lift off the floor."
      cannot_assess: "Frame the entire foot and floor contact line clearly without cropping or rack obstruction."

  - criterion_id: stance_width
    criterion_name: "Stance width (shoulder-width)"
    enabled: true
    side_view_observability: not_observable_side_view
    source:
      reference_page: "pp.14, 19-20"
      section: "Stance Width Geometry"
      citation_label: "Reference pp.14, 19-20"
    required_landmarks: []
    requires_bar_track: false
    rule_summary: "Shoulder-width stance geometry requires a frontal or rear camera perspective and cannot be verified from a pure side-view recording."
    enforce_pass_fail: false
    parameters: {}
    supported_cues:
      meets: "Stance width matches the supplied frontal reference."
      does_not_meet: "Adjust heel spacing to approximately shoulder width."
      cannot_assess: "Record an additional front or oblique 45-degree view if you want stance width evaluated."

  - criterion_id: toe_angle
    criterion_name: "Toe angle (~30 degrees out)"
    enabled: true
    side_view_observability: not_observable_side_view
    source:
      reference_page: "pp.14, 19-20"
      section: "Foot Angle Alignment"
      citation_label: "Reference pp.14, 19-20"
    required_landmarks: []
    requires_bar_track: false
    rule_summary: "Outward toe angle (~30 degrees) requires a frontal or overhead perspective and cannot be reliably measured from a pure side view."
    enforce_pass_fail: false
    parameters: {}
    supported_cues:
      meets: "Toe angle aligns with the supplied frontal reference."
      does_not_meet: "Turn both toes outward to roughly 30 degrees."
      cannot_assess: "Capture a front or oblique camera view to verify toe angle."

  - criterion_id: knees_track_feet
    criterion_name: "Knees track parallel to feet"
    enabled: true
    side_view_observability: not_observable_side_view
    source:
      reference_page: "pp.14, 22-23"
      section: "Knee Tracking Over Foot Line"
      citation_label: "Reference pp.14, 22-23"
    required_landmarks: []
    requires_bar_track: false
    rule_summary: "Medial/lateral knee tracking parallel to foot alignment requires a frontal or oblique camera view; side-view footage cannot detect knee valgus or tracking alignment."
    enforce_pass_fail: false
    parameters: {}
    supported_cues:
      meets: "Knees track parallel to the feet in frontal view."
      does_not_meet: "Shove the knees out in line with the toes throughout descent and ascent."
      cannot_assess: "Supply a front or 45-degree oblique view to assess whether knees track parallel to the feet."

  - criterion_id: eye_gaze
    criterion_name: "Eye gaze direction"
    enabled: true
    side_view_observability: conditional
    source:
      reference_page: "pp.23-26"
      section: "Gaze & Head Position"
      citation_label: "Reference pp.23-26"
    required_landmarks:
      - ear
      - eye
    requires_bar_track: false
    rule_summary: "Eye gaze is only assessable if face and eye direction are clearly visible at adequate resolution; ordinary full-body gym footage usually lacks eye-direction fidelity and defaults to Cannot assess."
    enforce_pass_fail: true
    parameters:
      min_face_landmark_confidence: 0.88
      min_video_height_px: 1080
    supported_cues:
      meets: "Head and eye line appear steady toward a fixed low-forward focal point."
      does_not_meet: "Fix your gaze on a steady spot slightly ahead on the floor rather than craning upward."
      cannot_assess: "Eye direction cannot be verified reliably from full-body side-view video resolution."
`;

export function parseAndValidateSkillYaml(yamlText: string): {
  ok: true;
  skill: SkillDefinition;
} | {
  ok: false;
  error: string;
} {
  try {
    const parsed = YAML.parse(yamlText);
    const result = SkillDefinitionSchema.safeParse(parsed);
    if (!result.success) {
      const issues = result.error.issues
        .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
        .join('; ');
      return { ok: false, error: `Skill validation failed: ${issues}` };
    }
    return { ok: true, skill: result.data };
  } catch (err) {
    return {
      ok: false,
      error: `Invalid YAML syntax: ${err instanceof Error ? err.message : 'Unable to parse YAML'}`,
    };
  }
}

export function getDefaultSkill(): SkillDefinition {
  const parsed = parseAndValidateSkillYaml(DEFAULT_SQUAT_SKILL_YAML);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return parsed.skill;
}

// Mirrors backend/app/api/health.py and session.py response models.

export type ServerStatus = "ready" | "limited" | "offline";

export interface HealthResponse {
  status: ServerStatus;
  message: string;
  version: string;
  app_env: string;
  auth_mode: string;
  /** Public sign-in settings (supabase mode only; null when not configured). */
  auth?: { supabase_url: string; supabase_anon_key: string } | null;
  storage_provider: string;
  database: { ok: boolean; detail: string | null };
  storage: { ok: boolean; detail: string | null };
  media_inspection: { ok: boolean; detail: string | null };
  uploads_available: boolean;
  analysis: {
    available: boolean;
    pipeline_implemented: boolean;
    runtime_installed: boolean;
    runtime_version: string | null;
    model_present: boolean;
    model_verified: boolean;
    model_version: string;
    runtime_selftest?: boolean;
    worker_running?: boolean;
    reason: string | null;
  };
  limits: {
    max_upload_mb: number;
    max_duration_seconds: number;
    accepted_extensions: string[];
  };
}

export interface SessionResponse {
  token: string;
  user_id: string;
  expires_at: string;
  auth_mode: string;
}

export interface MeResponse {
  user_id: string;
  auth_provider: string;
  created_at: string;
  preferences: Record<string, unknown>;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
  request_id: string | null;
}

// Mirrors backend/app/api/projects.py.

export interface ReferenceInfo {
  original_filename: string | null;
  duration: number;
  width: number;
  height: number;
  source_fps: number;
  size_bytes: number | null;
  codec: string | null;
  has_audio: boolean | null;
  warnings: string[];
  canonical_width?: number | null;
  canonical_height?: number | null;
  canonical_fps?: number | null;
  canonical_duration?: number | null;
  has_canonical?: boolean;
  has_poster?: boolean;
  analysis_fps?: number | null;
  pose_coverage?: number | null;
  quality?: QualityReport | null;
  pipeline_version?: string | null;
  model_version?: string | null;
  analyzed_at?: string | null;
  /** Who is in the video and whom we follow (spec amendment A2); null for one person. */
  subject?: SubjectInfo | null;
}

/** One real person detected in the video (backend app.pose.people). */
export interface SubjectCandidate {
  person: number; // 1-based, numbered left to right in the choosing frame
  box: [number, number, number, number]; // x0, y0, x1, y1 as fractions of the frame
  root: [number, number];
  position: string;
  share: number; // fraction of the video in which this person could be followed
}

export interface SubjectChoice {
  person: number;
  position: string;
  t: number;
  box: [number, number, number, number];
  chosen_at?: string | null;
}

export interface SubjectInfo {
  version: string;
  frame_time: number;
  has_frame: boolean;
  candidates: SubjectCandidate[];
  choice: SubjectChoice | null;
  followed: { fraction: number; lost_spans: [number, number][]; uncertain_spans: [number, number][] } | null;
}

export interface QualityReport {
  analyzed_frames: number;
  valid_frames: number;
  coverage: number;
  multi_person_fraction: number;
  feet_visible_fraction: number;
  mean_confidence: number;
  measured_joint_confidence?: number;
  interpolated_frames: number;
  failure: string | null;
  failure_message: string | null;
  warnings: string[];
  excluded_joints: Record<string, number>;
  torso_scale?: number | null;
  thresholds?: Record<string, number>;
  smoothing?: string;
}

export interface JobInfo {
  id: string;
  kind: string;
  status: "queued" | "running" | "succeeded" | "failed" | string;
  stage: string | null;
  progress: number;
  message: string | null;
  error_code: string | null;
  attempts?: number;
  retryable?: boolean;
  updated_at: string;
}

export interface Project {
  id: string;
  title: string;
  status: string;
  progress: number;
  is_demo: boolean;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  reference: ReferenceInfo | null;
  latest_job: JobInfo | null;
}

export interface ProjectList {
  projects: Project[];
  limit: number;
}

export interface Sample {
  id: string;
  title: string;
  license: string;
  attribution: string;
  framing: string;
}

export interface MediaUrl {
  url: string;
  expires_in: number;
  content_type: string;
  kind: MediaKind;
}

export type MediaKind = "source" | "canonical" | "poster" | "people";

/** [x, y, z, visibility, presence] in image-normalized coordinates. */
export type Landmark = [number, number, number, number, number];
export type Point3 = [number, number, number];

export interface PoseFrameData {
  poses_detected: number;
  landmarks: Landmark[] | null;
  smoothed: (Point3 | null)[];
  reliable: boolean[];
  interpolated: boolean[];
  normalized: (Point3 | null)[];
  world: Point3[] | null;
  angles: Record<string, number | null>;
  root: [number | null, number | null];
  travel: [number | null, number | null];
  com_estimate: [number | null, number | null];
  speed: (number | null)[];
  motion_energy: number | null;
  torso_lean: number | null;
  shoulder_tilt: number | null;
  hip_tilt: number | null;
  yaw_experimental: number | null;
  /** Set when following a chosen person (A2): whether they were found in this frame. */
  subject?: "followed" | "lost" | "uncertain" | null;
}

export interface PoseFrame {
  t: number;
  frame: number;
  valid: boolean;
  confidence: number;
  data: PoseFrameData;
}

export interface PosesResponse {
  project_id: string;
  status: string;
  pipeline_version: string | null;
  model_version: string | null;
  analysis_fps: number | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  coverage: number | null;
  quality: QualityReport | null;
  landmark_names: string[];
  connections: [number, number][];
  core_landmarks: number[];
  major_landmarks: number[];
  angle_definitions: Record<string, [number, number, number]>;
  frames: PoseFrame[];
}

export interface SectionFact {
  kind: string;
  side: "left" | "right" | "both" | null;
  value: number | null;
  mirror: string;
  direct: string;
}

export interface Section {
  id: string;
  position: number;
  start: number;
  end: number;
  title: string;
  /** Mirror perspective (default): the learner uses the dancer's own body side. */
  instruction: string | null;
  /** Video not mirrored: sides swap, as when following the screen like a reflection. */
  instruction_direct: string | null;
  instruction_experimental: boolean;
  facts: SectionFact[];
  untracked: string[];
  coverage: number | null;
  boundary_source: "automatic" | "manual";
  completed: boolean;
  thumbnail_url: string | null;
  algorithm_version: string | null;
}

export interface SectionsResponse {
  project_id: string;
  duration: number;
  min_section_seconds: number;
  max_sections: number;
  thumbnail_expires_in: number;
  sections: Section[];
}

export interface SectionEdit {
  id?: string;
  start: number;
  end: number;
  title?: string | null;
  completed?: boolean | null;
}

// Mirrors backend/app/api/practice.py.

export type CaptureSource = "webcam" | "upload";

export interface PracticeTarget {
  segment_id: string | null;
  title: string;
  /** Reference-video seconds. */
  start: number;
  end: number;
}

export interface PracticeSession {
  id: string;
  project_id: string;
  status: "uploaded" | "queued" | "processing" | "analyzed" | "failed" | string;
  progress: number;
  error_code: string | null;
  error_message: string | null;
  capture_source: CaptureSource;
  declared_mirrored: boolean | null;
  target: PracticeTarget;
  original_filename: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  source_fps: number | null;
  size_bytes: number | null;
  warnings: string[];
  canonical_width: number | null;
  canonical_height: number | null;
  canonical_duration: number | null;
  has_canonical: boolean;
  has_poster: boolean;
  analysis_fps: number | null;
  tracking_coverage: number | null;
  quality: QualityReport | null;
  pipeline_version: string | null;
  model_version: string | null;
  analyzed_at: string | null;
  created_at: string;
  latest_job: JobInfo | null;
  subject?: SubjectInfo | null;
  /** True once a still-valid score with an overall number is stored (Outcome 7). */
  scored: boolean;
  /** Compact summary of that stored score; null until the report was computed or when stale. */
  score?: ScoreSummary | null;
  /** Videos removed by the retention setting; scores and feedback remain (Outcome 9). */
  media_removed?: boolean;
}

export interface ScoreSummary {
  status: ScoreStatus | string | null;
  overall: number | null;
  version: string | null;
  confidence: number | null;
  components?: Partial<Record<ComponentKey, number | null>>;
}

export interface PracticeList {
  project_id: string;
  sessions: PracticeSession[];
  limit: number;
}

/** One reference frame's match in an attempt alignment (backend app.pose.alignment). */
export interface AlignmentFrame {
  ref_t: number; // seconds from the start of the practised window
  ref_src_t: number; // seconds on the reference video's own timeline
  learner_t: number;
  learner_src_t: number;
  cost: number | null; // null = not measurable on both videos (masked, never "wrong")
  position: number | null;
  angle: number | null;
  lean: number | null;
  direction: number | null;
  measured: boolean;
  reused: boolean;
  offset_s: number;
  missing: boolean;
}

export type AlignmentStatus = "aligned" | "insufficient_reference" | "insufficient_tracking" | "out_of_band";

export interface Alignment {
  version: string;
  status: AlignmentStatus | string;
  message?: string | null;
  scorable: boolean;
  reference_frames: number;
  learner_frames: number;
  reference_usable_frames: number;
  learner_usable_frames: number;
  window?: { start: number; end: number; segment_id: string | null };
  preferred_reason?: string;
  mirror?: {
    chosen: "direct" | "mirrored";
    decision: "clear" | "ambiguous";
    preferred: "direct" | "mirrored";
    margin: number;
    mean_cost: { direct: number | null; mirrored: number | null };
  };
  body_size_factor?: number | null;
  body_size_segments?: number;
  band_s?: number | null;
  reference_immobile?: boolean;
  reference_median_energy?: number | null;
  path?: [number, number][];
  frames?: AlignmentFrame[];
  summary?: {
    mean_cost: number | null;
    median_cost: number | null;
    equal_time_cost: number | null;
    measured_fraction: number | null;
    masked_fraction: number | null;
    missing_fraction: number | null;
    reuse_fraction: number | null;
    confidence: number | null;
  };
  timing?: {
    median_offset_s: number | null;
    speed_ratio: number | null;
    fit_intercept_s: number | null;
    max_local_deviation_s: number | null;
    off_spans: [number, number][];
  };
  warp?: {
    non_diagonal_fraction: number | null;
    max_learner_hold_s: number | null;
    max_reference_hold_s: number | null;
    learner_start_s: number | null;
    learner_end_s: number | null;
    attempt_ended_early_s?: number | null;
  };
  masked_spans?: [number, number][];
  missing_spans?: [number, number][];
  config?: Record<string, unknown>;
}

export interface AlignmentResponse {
  practice_id: string;
  cached: boolean;
  alignment: Alignment;
}

// ---------------------------------------------------------------- scoring (Outcome 7)

export type ScoreStatus = "scored" | "qualified" | "suppressed" | "not_scored";
export type ComponentKey = "pose" | "timing" | "sequence" | "joint_angles" | "rhythm";

export interface ScoreMoment {
  ref_t: number | null;
  learner_t: number | null;
  pose_value: number | null;
  joint_distance_torso: number | null;
  largest_differences: string[];
}

export interface SectionScore {
  id: string | null;
  title: string | null;
  start: number;
  end: number;
  compared_pairs: number;
  status: "scored" | "insufficient";
  overall: number | null;
  components: Partial<Record<ComponentKey, number | null>> | null;
}

export interface BodyPartScore {
  tracked: boolean;
  reason?: "not_in_reference" | "not_tracked";
  mean_distance_torso?: number | null;
  value?: number | null;
  pairs?: number;
}

/** Versioned score report (backend app.pose.scoring.score). */
export interface ScoreReport {
  version: string;
  alignment_version: string | null;
  status: ScoreStatus | string;
  reason?: string | null;
  reasons?: string[];
  message?: string | null;
  qualifiers?: string[];
  overall: number | null;
  components: Record<ComponentKey, number | null>;
  weights: Record<ComponentKey, number>;
  weights_used: Partial<Record<ComponentKey, number>>;
  warnings: string[];
  coverage: {
    reference_tracking: number | null;
    learner_tracking: number | null;
    compared_frames: number;
    reference_frames: number;
    visible_joint_coverage: number | null;
    masked_fraction: number | null;
    alignment_confidence: number | null;
    warp: number | null;
    confidence: number | null;
  };
  evidence?: {
    pose?: { mean_joint_distance_torso: number | null; mean_lean_difference_deg: number | null; pairs: number };
    joint_angles?: { focused_angle_error_deg: number | null; pairs: number };
    timing?: { median_offset_s: number | null; mean_abs_offset_s: number | null; on_time_share: number | null; tolerance_s: number };
    sequence?: {
      matched_share: number | null;
      missing_share: number | null;
      held_share: number | null;
      mean_direction_disagreement: number | null;
      non_diagonal_fraction: number | null;
    };
    rhythm?: { unavailable?: string; envelope_correlation?: number | null; pace_ratio?: number | null; experimental?: boolean };
  };
  body_parts?: Record<string, BodyPartScore>;
  moments?: { worst: ScoreMoment[]; best: ScoreMoment | null };
  sections?: SectionScore[];
  window?: { start: number; end: number; segment_id: string | null };
  feedback?: Feedback;
}

export interface ScoreReportResponse {
  practice_id: string;
  cached: boolean;
  report: ScoreReport;
  coach?: CoachSummary;
}

// --- Outcome 9: coach summary, progress, retention (backend app/pose/coach.py, services/progress.py)

export interface CoachSectionRef {
  id: string | null;
  title: string | null;
  start: number | null;
  end: number | null;
  score: number | null;
}

export interface PracticeNext {
  segment_id: string | null;
  title: string | null;
  start?: number | null;
  end?: number | null;
  reason: "weakest_section" | "same_target" | "full_dance" | "retry" | "lowest_section_score" | "untried_section" | "next_unfinished_section" | string;
  score?: number | null;
  from_attempt?: string | null;
}

export interface CoachCompare {
  previous_id: string;
  previous_created_at: string | null;
  previous_overall: number;
  delta: number;
  direction: "up" | "down" | "same";
  components: Partial<Record<ComponentKey, number>>;
  loose: boolean;
}

export interface CoachSummary {
  version: string;
  status: "ready" | "no_score";
  headline: string;
  sentences: string[];
  tip?: string;
  strongest_section: CoachSectionRef | null;
  weakest_section: CoachSectionRef | null;
  most_common: {
    category: string;
    body_part: string | null;
    count: number;
    item_id: string;
    message: string | null;
    learner_time: number | null;
    label: string;
  } | null;
  areas: { component: ComponentKey; label: string; score: number; lost: number }[];
  best_pose: { learner_t: number; ref_t: number | null } | null;
  compare: CoachCompare | null;
  practice_next: PracticeNext | null;
}

export interface HistoryEntry {
  id: string;
  created_at: string | null;
  status: string;
  segment_id: string | null;
  target_title: string;
  score_status: string | null;
  overall: number | null;
  components: Partial<Record<ComponentKey, number | null>> | null;
  version: string | null;
  media_removed: boolean;
}

export interface TargetProgress {
  attempts: number;
  scored: number;
  latest: HistoryEntry | null;
  best: HistoryEntry | null;
  change_since_first: number | null;
  change_since_previous: number | null;
}

export interface SectionProgress extends TargetProgress {
  id: string;
  title: string;
  start: number;
  end: number;
  completed: boolean;
}

export interface DanceProgress {
  project_id: string;
  title: string;
  status: string;
  is_demo: boolean;
  has_poster: boolean;
  duration: number | null;
  created_at: string | null;
  sections_total: number;
  sections_completed: number;
  attempts_total: number;
  scored_total: number;
  last_practiced_at: string | null;
  latest: HistoryEntry | null;
  best: HistoryEntry | null;
  full_dance: TargetProgress;
  sections: SectionProgress[];
  history: HistoryEntry[];
  practice_next: PracticeNext | null;
}

export type Retention = "keep_until_deleted" | "30_days" | "7_days";

export interface ProgressResponse {
  dances: DanceProgress[];
  totals: { dances: number; attempts: number; scored: number; sections_completed: number; sections_total: number };
  retention: Retention;
}

export interface PreferencesResponse {
  preferences: Record<string, unknown>;
  videos_removed: number;
}

// --- Outcome 8: timestamped feedback (backend app/pose/feedback.py, "feedback-2") ---------

export type FeedbackSeverity = "high" | "medium" | "low" | "positive" | "info";
export type FeedbackCategory = "joint_angle" | "posture" | "timing" | "tempo" | "missing_move" | "positive" | "tracking";
export type OverlayLevel = "good" | "moderate" | "off" | null;

export interface FeedbackItem {
  id: string;
  category: FeedbackCategory | string;
  /** The learner's OWN body part (already swapped when compared as a mirror image). */
  body_part: string | null;
  /** The dancer's body part it was compared with. */
  reference_body_part: string | null;
  mirrored: boolean;
  severity: FeedbackSeverity | string;
  message: string;
  measured_delta: number | null;
  unit: string | null;
  /** Reference-video seconds. */
  reference_time: number;
  /** Attempt seconds. */
  learner_time: number;
  reference_span: [number, number];
  learner_span: [number, number];
  replay: { learner_start: number; learner_end: number; reference_start: number; reference_end: number };
  section_id: string | null;
  section_title: string | null;
  evidence: Record<string, unknown>;
}

export interface FeedbackSection {
  id: string | null;
  title: string | null;
  start: number;
  end: number;
  corrections: number;
  positives: number;
  top_item_id: string | null;
  score: number | null;
}

export interface OverlayFrame {
  ref_t: number;
  learner_t: number;
  parts: Record<string, OverlayLevel>;
}

export interface Feedback {
  version: string;
  status: "ready" | "unavailable" | string;
  reason?: string | null;
  message?: string | null;
  confident?: boolean;
  mirrored?: boolean;
  items: FeedbackItem[];
  notes: FeedbackItem[];
  sections: FeedbackSection[];
  overlay: OverlayFrame[];
  summary: {
    corrections: number;
    positives: number;
    most_common: { category: string; body_part: string | null; count: number; item_id: string } | null;
    dropped_for_density?: number;
  };
}

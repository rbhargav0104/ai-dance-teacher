import type {
  AlignmentResponse,
  DanceProgress,
  PreferencesResponse,
  ProgressResponse,
  Retention,
  ScoreReportResponse,
  ApiErrorBody,
  HealthResponse,
  JobInfo,
  MediaKind,
  MediaUrl,
  MeResponse,
  CaptureSource,
  PracticeList,
  PracticeSession,
  Project,
  ProjectList,
  PosesResponse,
  Sample,
  Section,
  SectionEdit,
  SectionsResponse,
  SessionResponse,
} from "./types";

const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");
const TOKEN_KEY = "adt.session.v1";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class NetworkError extends Error {
  constructor() {
    super("The studio could not be reached.");
    this.name = "NetworkError";
  }
}

function readToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeToken(token: string | null): void {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable: session lives only in memory for this tab */
  }
}

let memoryToken: string | null = null;

async function raw(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(`${API_BASE}${path}`, { cache: "no-store", ...init });
  } catch {
    throw new NetworkError();
  }
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  if (res.ok) return (await res.json()) as T;
  let body: ApiErrorBody | null = null;
  try {
    body = (await res.json()) as ApiErrorBody;
  } catch {
    /* non-JSON error */
  }
  throw new ApiError(
    res.status,
    body?.error.code ?? "http_error",
    body?.error.message ?? `Request failed (${res.status}).`,
  );
}

export async function getHealth(): Promise<HealthResponse> {
  return parse<HealthResponse>(await raw("/api/health"));
}

async function createSession(): Promise<string> {
  const session = await parse<SessionResponse>(await raw("/api/session", { method: "POST" }));
  memoryToken = session.token;
  writeToken(session.token);
  return session.token;
}

// The studio's first render fires several requests at once; without this they would each create
// their own anonymous session (last write wins), splitting a new visitor's first calls across
// identities. One creation in flight at a time; everyone waits for it.
let creating: Promise<string> | null = null;
function createSessionOnce(): Promise<string> {
  creating ??= createSession().finally(() => {
    creating = null;
  });
  return creating;
}

async function ensureToken(): Promise<string> {
  return memoryToken ?? readToken() ?? createSessionOnce();
}

/**
 * Where bearer tokens come from. Local dev: an anonymous server-issued session (renewed by
 * creating a fresh one). Supabase (production): the signed-in account's access token, renewed
 * with its refresh token; when that fails the account is signed out and the sign-in screen shows.
 */
export interface AuthProvider {
  kind: "local" | "supabase";
  token(): Promise<string>;
  /** Called once after a 401. Returns a new token to retry with, or null (no retry). */
  renew(): Promise<string | null>;
  /** After "Delete all my data". */
  afterAccountDeleted(): Promise<void>;
}

export const localAuth: AuthProvider = {
  kind: "local",
  token: ensureToken,
  async renew() {
    memoryToken = null;
    writeToken(null);
    return createSessionOnce();
  },
  async afterAccountDeleted() {
    clearSession();
  },
};

let provider: AuthProvider = localAuth;

/** Install the provider chosen from /api/health (see AuthGate). */
export function setAuthProvider(next: AuthProvider | null): void {
  provider = next ?? localAuth;
}

export function authProvider(): AuthProvider {
  return provider;
}

/**
 * Authenticated request. On a 401, renew the token once (local: a fresh session; Supabase: the
 * refresh token) and retry exactly once (spec 25). Callers must only use this for requests that
 * are safe to repeat (idempotent, or rejected before persistence).
 */
export async function authed<T>(path: string, init: RequestInit = {}): Promise<T> {
  const send = (token: string) =>
    raw(path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });

  const auth = provider;
  let res = await send(await auth.token());
  if (res.status === 401) {
    const renewed = await auth.renew();
    if (renewed) res = await send(renewed);
  }
  return parse<T>(res);
}

export function getMe(): Promise<MeResponse> {
  return authed<MeResponse>("/api/me");
}

export const listProjects = () => authed<ProjectList>("/api/projects");
export const getProject = (id: string) =>
  authed<Project>(`/api/projects/${encodeURIComponent(id)}`);
export const deleteProject = (id: string) =>
  authed<void>(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
export const getMedia = (id: string, kind: MediaKind = "source") =>
  authed<MediaUrl>(`/api/projects/${encodeURIComponent(id)}/media/${kind}`);
export const getSourceMedia = (id: string) => getMedia(id, "source");
export const startAnalysis = (id: string, rerun = false) =>
  authed<JobInfo>(`/api/projects/${encodeURIComponent(id)}/analysis`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rerun }),
  });
/** Choose whom to follow in a multi-person video (A2); re-runs the real analysis. */
export const chooseSubject = (id: string, person: number) =>
  authed<JobInfo>(`/api/projects/${encodeURIComponent(id)}/subject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ person }),
  });
export const getPoses = (id: string) =>
  authed<PosesResponse>(`/api/projects/${encodeURIComponent(id)}/poses`);
const sectionsPath = (id: string) => `/api/projects/${encodeURIComponent(id)}/segments`;
export const getSections = (id: string) => authed<SectionsResponse>(sectionsPath(id));
/** Replace the section list (validated server-side: full coverage, no gaps or overlaps). */
export const saveSections = (id: string, sections: SectionEdit[]) =>
  authed<SectionsResponse>(sectionsPath(id), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sections }),
  });
export const updateSection = (id: string, sectionId: string, patch: { title?: string; completed?: boolean }) =>
  authed<Section>(`${sectionsPath(id)}/${encodeURIComponent(sectionId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
export const regenerateSections = (id: string) =>
  authed<SectionsResponse>(`${sectionsPath(id)}/regenerate`, { method: "POST" });
export const listSamples = async () => parse<Sample[]>(await raw("/api/samples"));
export const addSample = (sampleId: string) =>
  authed<Project>("/api/projects/sample", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sample_id: sampleId }),
  });

/** Resolve a server-relative media URL against the API base (same-origin by default). */
export const mediaHref = (url: string) => `${API_BASE}${url}`;

export interface UploadHandle {
  promise: Promise<Project>;
  abort: () => void;
}

export interface UploadOptions {
  file: File;
  title?: string;
  /** Stable per selected file: a manual retry after a network error can never duplicate it. */
  idempotencyKey: string;
  onProgress?: (fraction: number) => void;
}

export class UploadAborted extends Error {
  constructor() {
    super("Upload cancelled.");
    this.name = "UploadAborted";
  }
}

interface XhrRequest {
  path: string;
  fields: Record<string, string>;
  file: File;
  idempotencyKey: string;
  onProgress?: (fraction: number) => void;
}

function xhrUpload(token: string, req: XhrRequest, setXhr: (x: XMLHttpRequest) => void) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    setXhr(xhr);
    xhr.open("POST", `${API_BASE}${req.path}`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("Idempotency-Key", req.idempotencyKey);
    xhr.responseType = "text";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) req.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* non-JSON (proxy error page) */
      }
      resolve({ status: xhr.status, body });
    };
    xhr.onerror = () => reject(new NetworkError());
    xhr.onabort = () => reject(new UploadAborted());
    const form = new FormData();
    for (const [k, v] of Object.entries(req.fields)) form.append(k, v);
    form.append("file", req.file, req.file.name);
    xhr.send(form);
  });
}

function bodyOrThrow<T>(res: { status: number; body: unknown }): T {
  if (res.status >= 200 && res.status < 300) return res.body as T;
  const err = (res.body as ApiErrorBody | null)?.error;
  if (res.status === 413 && !err) {
    throw new ApiError(413, "file_too_large", "This video is larger than the server accepts.");
  }
  throw new ApiError(
    res.status,
    err?.code ?? "http_error",
    err?.message ?? `Upload failed (${res.status}).`,
  );
}

/**
 * Multipart upload with real byte progress. A 401 is always raised before anything is
 * persisted, so it is safe to refresh the local session and retry exactly once (spec 25).
 * Network failures are surfaced, never auto-retried; a manual retry reuses the idempotency key.
 */
function upload<T>(req: XhrRequest): { promise: Promise<T>; abort: () => void } {
  let current: XMLHttpRequest | null = null;
  let aborted = false;
  const setXhr = (x: XMLHttpRequest) => {
    current = x;
  };
  const promise = (async () => {
    const auth = provider;
    let res = await xhrUpload(await auth.token(), req, setXhr);
    if (res.status === 401 && !aborted) {
      const renewed = await auth.renew();
      if (renewed && !aborted) {
        req.onProgress?.(0);
        res = await xhrUpload(renewed, req, setXhr);
      }
    }
    return bodyOrThrow<T>(res);
  })();
  return {
    promise,
    abort: () => {
      aborted = true;
      current?.abort();
    },
  };
}

/** Upload a reference video (new dance). */
export function uploadReference(opts: UploadOptions): UploadHandle {
  return upload<Project>({
    path: "/api/projects",
    fields: opts.title ? { title: opts.title } : {},
    file: opts.file,
    idempotencyKey: opts.idempotencyKey,
    onProgress: opts.onProgress,
  });
}

export interface PracticeUploadOptions {
  projectId: string;
  file: File;
  segmentId: string | null;
  captureSource: CaptureSource;
  /** The video itself is a mirror image (e.g. exported from a selfie app). */
  mirrored: boolean;
  idempotencyKey: string;
  onProgress?: (fraction: number) => void;
}

/** Upload a learner attempt (webcam recording or file). Analysis starts server-side. */
export function uploadPractice(opts: PracticeUploadOptions): { promise: Promise<PracticeSession>; abort: () => void } {
  const fields: Record<string, string> = {
    capture_source: opts.captureSource,
    mirrored: opts.mirrored ? "true" : "false",
  };
  if (opts.segmentId) fields.segment_id = opts.segmentId;
  return upload<PracticeSession>({
    path: `/api/projects/${encodeURIComponent(opts.projectId)}/practice-sessions`,
    fields,
    file: opts.file,
    idempotencyKey: opts.idempotencyKey,
    onProgress: opts.onProgress,
  });
}

const practicePath = (id: string) => `/api/practice-sessions/${encodeURIComponent(id)}`;
export const listPractice = (projectId: string) =>
  authed<PracticeList>(`/api/projects/${encodeURIComponent(projectId)}/practice-sessions`);
export const getPractice = (id: string) => authed<PracticeSession>(practicePath(id));
export const deletePractice = (id: string) => authed<void>(practicePath(id), { method: "DELETE" });
export const startPracticeAnalysis = (id: string, rerun = false) =>
  authed<JobInfo>(`${practicePath(id)}/analysis`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rerun }),
  });
export const choosePracticeSubject = (id: string, person: number) =>
  authed<JobInfo>(`${practicePath(id)}/subject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ person }),
  });
export const getPracticePoses = (id: string) => authed<PosesResponse>(`${practicePath(id)}/poses`);
export const getPracticeAlignment = (id: string) => authed<AlignmentResponse>(`${practicePath(id)}/alignment`);
export const getPracticeReport = (id: string) => authed<ScoreReportResponse>(`${practicePath(id)}/report`);
export const getProgress = () => authed<ProgressResponse>("/api/progress");
export const getProjectProgress = (id: string) =>
  authed<DanceProgress>(`/api/projects/${encodeURIComponent(id)}/progress`);
export const setRetention = (retention: Retention) =>
  authed<PreferencesResponse>("/api/me/preferences", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ retention }),
  });
/** Delete every dance, attempt, score and video of this user. Local: the next request starts a
 * fresh, empty session. Supabase: the server also removes the sign-in account (when configured)
 * and this browser is signed out. */
export async function deleteEverything(): Promise<void> {
  const auth = provider;
  await authed<void>("/api/me", { method: "DELETE" });
  await auth.afterAccountDeleted();
}

function clearSession(): void {
  memoryToken = null;
  writeToken(null);
}
export const getPracticeMedia = (id: string, kind: MediaKind = "canonical") =>
  authed<MediaUrl>(`${practicePath(id)}/media/${kind}`);

/** Test hook. */
export function __resetSessionForTests(): void {
  clearSession();
  provider = localAuth;
}

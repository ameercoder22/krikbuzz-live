import type {
  AskResponse,
  AuthResponse,
  BallsResponse,
  ChatHistoryResponse,
  CreatePredictionResponse,
  LeaderboardResponse,
  MatchesResponse,
  PredictionBucket,
  PredictionsResponse,
  PublicUser,
  SendChatResponse,
  SimulateResponse,
  SimulationStatusResponse,
} from '../types/api';

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
  token?: string | null;
  signal?: AbortSignal;
}

async function requestJson<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }

  const res = await fetch(url, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  let payload: unknown = null;
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    payload = await res.json();
  }

  if (!res.ok) {
    const errObj = payload as { error?: string; details?: unknown } | null;
    const message =
      typeof errObj?.error === 'string' && errObj.error.trim().length > 0
        ? errObj.error
        : `Request failed with status ${res.status}`;
    throw new ApiError(res.status, message, errObj?.details);
  }

  return payload as T;
}

export function signup(payload: {
  email: string;
  password: string;
  name: string;
}): Promise<AuthResponse> {
  return requestJson<AuthResponse>('/api/auth/signup', {
    method: 'POST',
    body: payload,
  });
}

export function login(payload: { email: string; password: string }): Promise<AuthResponse> {
  return requestJson<AuthResponse>('/api/auth/login', {
    method: 'POST',
    body: payload,
  });
}

export function fetchMe(token: string, signal?: AbortSignal): Promise<{ user: PublicUser }> {
  return requestJson<{ user: PublicUser }>('/api/auth/me', {
    token,
    signal,
  });
}

export function fetchMatches(signal?: AbortSignal): Promise<MatchesResponse> {
  return requestJson<MatchesResponse>('/api/matches', { signal });
}

export function fetchMatchBalls(
  matchId: string,
  since = 0,
  signal?: AbortSignal
): Promise<BallsResponse> {
  const safeId = encodeURIComponent(matchId);
  const safeSince = Math.max(0, Math.floor(since));
  return requestJson<BallsResponse>(`/api/matches/${safeId}/balls?since=${safeSince}`, { signal });
}

export function triggerSimulateBall(
  matchId: string,
  token: string,
  requestId?: string
): Promise<SimulateResponse> {
  const safeId = encodeURIComponent(matchId);
  return requestJson<SimulateResponse>(`/api/matches/${safeId}/simulate`, {
    method: 'POST',
    token,
    headers: requestId ? { 'Idempotency-Key': requestId } : undefined,
    body: requestId ? { requestId } : undefined,
  });
}

export function fetchSimulationRequestStatus(
  matchId: string,
  requestId: string,
  token: string,
  signal?: AbortSignal
): Promise<SimulationStatusResponse> {
  const safeId = encodeURIComponent(matchId);
  const safeRequestId = encodeURIComponent(requestId);
  return requestJson<SimulationStatusResponse>(
    `/api/matches/${safeId}/simulate/${safeRequestId}`,
    {
      token,
      signal,
    }
  );
}

export function fetchUserPredictions(
  matchId: string,
  token: string,
  signal?: AbortSignal
): Promise<PredictionsResponse> {
  const safeId = encodeURIComponent(matchId);
  return requestJson<PredictionsResponse>(`/api/matches/${safeId}/predictions`, {
    token,
    signal,
  });
}

export function submitPrediction(
  matchId: string,
  payload: { innings: 1 | 2; over: number; bucket: PredictionBucket },
  token: string
): Promise<CreatePredictionResponse> {
  const safeId = encodeURIComponent(matchId);
  return requestJson<CreatePredictionResponse>(`/api/matches/${safeId}/predictions`, {
    method: 'POST',
    body: payload,
    token,
  });
}

export function fetchLeaderboard(
  matchId: string,
  signal?: AbortSignal
): Promise<LeaderboardResponse> {
  const safeId = encodeURIComponent(matchId);
  return requestJson<LeaderboardResponse>(`/api/matches/${safeId}/leaderboard`, {
    signal,
  });
}

export function askMatch(
  matchId: string,
  question: string,
  token: string | null
): Promise<AskResponse> {
  const safeId = encodeURIComponent(matchId);
  return requestJson<AskResponse>(`/api/matches/${safeId}/ask`, {
    method: 'POST',
    body: { question },
    token,
  });
}

export function fetchChatHistory(
  matchId: string,
  signal?: AbortSignal
): Promise<ChatHistoryResponse> {
  const safeId = encodeURIComponent(matchId);
  return requestJson<ChatHistoryResponse>(`/api/matches/${safeId}/chat`, { signal });
}

export function sendChatMessage(
  matchId: string,
  text: string,
  token: string
): Promise<SendChatResponse> {
  const safeId = encodeURIComponent(matchId);
  return requestJson<SendChatResponse>(`/api/matches/${safeId}/chat`, {
    method: 'POST',
    body: { text },
    token,
  });
}

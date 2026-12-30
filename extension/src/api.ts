import type { CreatureStatus, SpeciesId, StatBlock, TribeId } from "@wildweb/shared";
import type { AuthManager } from "./auth";

export interface Profile {
  id: string;
  displayName: string;
  tribeId: TribeId | null;
  tribePickedAt: string | null;
  energy: number;
  energyUpdatedAt: string;
  hatchedAt: string | null;
  createdAt: string;
  smallestTribeBonus: boolean;
}

export interface Creature {
  id: string;
  ownerId: string;
  speciesId: SpeciesId;
  stats: StatBlock;
  care: number;
  careDay: string | null;
  status: CreatureStatus;
  koUntil: string | null;
  createdAt: string;
}

export interface Nudge {
  smallestTribe: TribeId;
  counts: Record<TribeId, number>;
}

export interface MeResponse {
  userId: string;
  profile: Profile | null;
  creatures: Creature[];
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiClient {
  getMe(): Promise<MeResponse>;
  completeSignup(turnstileToken: string): Promise<{ profile: Profile }>;
  pickTribe(tribeId: TribeId): Promise<{ profile: Profile; nudge: Nudge }>;
  hatchStarter(): Promise<{ creature: Creature }>;
}

type TokenSource = Pick<AuthManager, "ensureAccessToken" | "refresh">;

export function createApiClient(options: {
  apiUrl: string;
  auth: TokenSource;
  fetchImpl?: typeof fetch;
}): ApiClient {
  const baseUrl = options.apiUrl.replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;

  const errorFromResponse = async (response: Response): Promise<ApiError> => {
    let code = "request_failed";
    let message = `Request failed with status ${response.status}`;
    try {
      const body = (await response.json()) as {
        error?: { code?: unknown; message?: unknown };
      };
      if (typeof body.error?.code === "string") {
        code = body.error.code;
      }
      if (typeof body.error?.message === "string") {
        message = body.error.message;
      }
    } catch {
      // Keep the fallback error text when the body is not JSON.
    }
    return new ApiError(response.status, code, message);
  };

  const request = async <T>(
    path: string,
    init: { method?: string; body?: unknown } = {},
    retried = false,
  ): Promise<T> => {
    const token = await options.auth.ensureAccessToken();
    if (!token) {
      throw new ApiError(401, "unauthorized", "Not signed in");
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    if (response.status === 401 && !retried) {
      const refreshed = await options.auth.refresh();
      if (refreshed) {
        return request<T>(path, init, true);
      }
    }
    if (!response.ok) {
      throw await errorFromResponse(response);
    }
    return (await response.json()) as T;
  };

  return {
    getMe: () => request<MeResponse>("/me"),
    completeSignup: (turnstileToken) =>
      request<{ profile: Profile }>("/auth/complete-signup", {
        method: "POST",
        body: { turnstileToken },
      }),
    pickTribe: (tribeId) =>
      request<{ profile: Profile; nudge: Nudge }>("/me/tribe", {
        method: "POST",
        body: { tribeId },
      }),
    hatchStarter: () => request<{ creature: Creature }>("/me/hatch", { method: "POST" }),
  };
}

import type { ServerEnv } from "./config";

export interface RpcOptions {
  /** Abort the call after this many milliseconds. */
  timeoutMs?: number;
}

/** Calls a Postgres function over PostgREST with the service role. */
export type SupabaseRpc = <T>(
  name: string,
  body: Record<string, unknown>,
  options?: RpcOptions,
) => Promise<T>;

type RequiredSupabaseEnv = Pick<ServerEnv, "SUPABASE_URL" | "SUPABASE_SERVICE_ROLE_KEY">;

export function hasSupabaseConfig(env: ServerEnv): env is ServerEnv & {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
} {
  return Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

export function createSupabaseRpc(
  env: RequiredSupabaseEnv,
  fetchImpl: typeof fetch = fetch,
): SupabaseRpc {
  const baseUrl = env.SUPABASE_URL?.trim().replace(/\/$/, "");
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!baseUrl || !serviceKey) {
    throw new Error("Supabase RPC requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  }
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };

  return async <T>(name: string, body: Record<string, unknown>, options: RpcOptions = {}) => {
    const init: RequestInit = { method: "POST", headers, body: JSON.stringify(body) };
    if (options.timeoutMs !== undefined) {
      init.signal = AbortSignal.timeout(options.timeoutMs);
    }
    const response = await fetchImpl(`${baseUrl}/rest/v1/rpc/${name}`, init);
    if (!response.ok) {
      throw new Error(`Supabase RPC ${name} failed with status ${response.status}`);
    }
    return (await response.json()) as T;
  };
}

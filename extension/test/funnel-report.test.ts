import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fetchFunnel, parseFunnelArgs } from "../../scripts/funnel-report.ts";

// scripts/funnel-report.ts (onboarding O4, ADR-0128). The report text itself
// is tested with formatFunnelReport in shared/test/onboarding.test.ts.

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const NOW = Date.UTC(2027, 0, 15, 20);

describe("funnel report script", () => {
  it("defaults to the last 14 days through today and reads --from/--to", () => {
    expect(parseFunnelArgs([], NOW)).toEqual({ from: "2027-01-01", to: "2027-01-16" });
    expect(parseFunnelArgs(["--from", "2027-01-03", "--to", "2027-01-10"], NOW)).toEqual({
      from: "2027-01-03",
      to: "2027-01-10",
    });
  });

  it("refuses unknown options, bad dates and an empty window", () => {
    expect(() => parseFunnelArgs(["--since", "2027-01-01"], NOW)).toThrow(/Unknown option/);
    expect(() => parseFunnelArgs(["--from"], NOW)).toThrow(/needs a date/);
    expect(() => parseFunnelArgs(["--from", "01/03/2027"], NOW)).toThrow(/needs a date/);
    expect(() => parseFunnelArgs(["--from", "2027-01-10", "--to", "2027-01-10"], NOW)).toThrow(
      /after/,
    );
  });

  it("calls onboarding_funnel with the service role and the UTC window, and reads counts", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify([
          { step_no: 1, step: "signed_up", players: 12 },
          { step_no: 10, step: "skipped_tutorial", players: "2" },
        ]),
        { status: 200 },
      );
    }) as typeof fetch;
    const rows = await fetchFunnel(
      { SUPABASE_URL: "https://ref.supabase.co/", SUPABASE_SERVICE_ROLE_KEY: "service-key" },
      { from: "2027-01-01", to: "2027-01-08" },
      fakeFetch,
    );
    expect(rows).toEqual([
      { step_no: 1, step: "signed_up", players: 12 },
      { step_no: 10, step: "skipped_tutorial", players: 2 },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://ref.supabase.co/rest/v1/rpc/onboarding_funnel");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      p_from: "2027-01-01T00:00:00Z",
      p_to: "2027-01-08T00:00:00Z",
    });
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer service-key");
  });

  it("fails clearly without credentials or on a refused call", async () => {
    await expect(fetchFunnel({}, { from: "2027-01-01", to: "2027-01-02" })).rejects.toThrow(
      /SUPABASE_URL/,
    );
    const refused = (async () => new Response("{}", { status: 401 })) as typeof fetch;
    await expect(
      fetchFunnel(
        { SUPABASE_URL: "https://ref.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k" },
        { from: "2027-01-01", to: "2027-01-02" },
        refused,
      ),
    ).rejects.toThrow(/status 401/);
  });

  it("runs through node as `pnpm funnel` does and explains a missing key", () => {
    let stderr = "";
    try {
      execFileSync(process.execPath, [path.join(repoRoot, "scripts", "funnel-report.ts")], {
        cwd: repoRoot,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "" },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      stderr = String((error as { stderr?: string }).stderr ?? "");
    }
    expect(stderr).toContain("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
  });
});

export type TurnstileVerifier = (token: string) => Promise<boolean>;

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export function createTurnstileVerifier(
  secret: string,
  fetchImpl: typeof fetch = fetch,
): TurnstileVerifier {
  return async (token) => {
    const body = new URLSearchParams({ secret, response: token });
    const response = await fetchImpl(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) {
      throw new Error(`Turnstile verification failed with status ${response.status}`);
    }
    const result = (await response.json()) as { success?: unknown };
    return result.success === true;
  };
}

export interface TurnstilePageOptions {
  siteKey: string;
  redirectUri: string;
  nonce: string;
}

const CHROMIUMAPP_SUFFIX = ".chromiumapp.org";
const SITE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

// Only our own extension's identity redirect may receive the Turnstile token:
// https://<extension-id>.chromiumapp.org/... for Chrome/Edge ids from EXTENSION_ORIGIN
// (comma-separated, ADR-0026), and https://<sha1(gecko id)>.extensions.allizom.org/...
// for Firefox ids from FIREFOX_EXTENSION_ID (ADR-0032). With neither configured the
// bridge refuses every redirect (fail closed).
export function isAllowedTurnstileRedirect(
  value: unknown,
  extensionIds: string | readonly string[] | null,
  firefoxRedirectHosts: readonly string[] = [],
): value is string {
  const ids = (typeof extensionIds === "string" ? [extensionIds] : (extensionIds ?? []))
    .filter((id) => id.length > 0)
    .map((id) => id.toLowerCase());
  const firefoxHosts = firefoxRedirectHosts
    .filter((host) => host.length > 0)
    .map((host) => host.toLowerCase());
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    (ids.length === 0 && firefoxHosts.length === 0)
  ) {
    return false;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) {
      return false;
    }
    return (
      ids.some((id) => url.hostname === `${id}${CHROMIUMAPP_SUFFIX}`) ||
      firefoxHosts.includes(url.hostname)
    );
  } catch {
    return false;
  }
}

export function isSafeSiteKey(value: unknown): value is string {
  return typeof value === "string" && SITE_KEY_PATTERN.test(value);
}

function scriptJson(value: string): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

export function turnstilePageCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' https://challenges.cloudflare.com`,
    "frame-src https://challenges.cloudflare.com",
    "connect-src https://challenges.cloudflare.com",
    "img-src https://challenges.cloudflare.com data:",
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export function renderTurnstilePage(options: TurnstilePageOptions): string {
  const siteKey = scriptJson(options.siteKey);
  const redirectUri = scriptJson(options.redirectUri);
  const nonce = options.nonce;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Wildweb verification</title>
    <style>
      body { font-family: system-ui, sans-serif; margin: 24px; max-width: 420px; }
      p { color: #374151; }
    </style>
  </head>
  <body>
    <h1>Wildweb verification</h1>
    <p id="hint">Complete the check below to finish creating your account. This window closes after it succeeds.</p>
    <div id="wildweb-widget"></div>
    <p id="wildweb-failure" hidden>Verification could not load. Close this window and try again.</p>
    <script nonce="${nonce}">
      window.wildwebTurnstileLoad = function () {
        var siteKey = ${siteKey};
        var redirectUri = ${redirectUri};
        function fail() {
          var failure = document.getElementById("wildweb-failure");
          if (failure) {
            failure.hidden = false;
          }
        }
        function finish(token) {
          try {
            var url = new URL(redirectUri);
            url.searchParams.set("token", token);
            window.location.replace(url.toString());
          } catch (error) {
            fail();
          }
        }
        try {
          window.turnstile.render("#wildweb-widget", {
            sitekey: siteKey,
            callback: finish,
            "error-callback": fail,
            "expired-callback": fail
          });
        } catch (error) {
          fail();
        }
      };
    </script>
    <script
      nonce="${nonce}"
      src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=wildwebTurnstileLoad"
      async
      defer
    ></script>
  </body>
</html>
`;
}

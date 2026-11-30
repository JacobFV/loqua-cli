/** Exit codes used by every command. Documented in the README. */
export const EXIT = {
  OK: 0,
  /** Validation / extraction problems, or a generic failure. */
  FAILURE: 1,
  /** Bad flags, bad or missing config. */
  USAGE: 2,
  /** Missing or rejected credentials. */
  AUTH: 3,
  /** The API (or the network) returned an error. */
  API: 4,
  /** A translation job failed or timed out. */
  JOB: 5,
} as const;

export class CliError extends Error {
  exitCode: number;
  hint?: string;
  code?: string;
  /** The command already printed its own JSON result; do not print a second error document. */
  jsonReported: boolean;
  constructor(message: string, opts: { exitCode?: number; hint?: string; code?: string; jsonReported?: boolean } = {}) {
    super(message);
    this.name = "CliError";
    this.exitCode = opts.exitCode ?? EXIT.FAILURE;
    this.hint = opts.hint;
    this.code = opts.code;
    this.jsonReported = opts.jsonReported ?? false;
  }
}

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const API_HINTS: Record<string, string> = {
  unauthenticated:
    "Your credentials were rejected. Run `generic-translation login`, or set GENERIC_TRANSLATION_API_KEY (in .env.local) to a valid project key.",
  permission_missing:
    "This key or account is not allowed to do that. Project keys need the right permissions (for example `translations:enqueue` to translate and `translations:write` to publish). Create a new key with `generic-translation keys create --permissions ...`.",
  not_found:
    "The resource does not exist. Check the project id (GENERIC_TRANSLATION_PROJECT_ID / `projectId` in generic-translation.config.json) and that the key belongs to that project.",
  conflict: "The resource already exists or was changed by someone else. Re-run the command.",
  rate_limited: "You are sending requests too quickly. Wait a moment and try again.",
  invalid_request: "The API rejected the request as malformed. Run `generic-translation validate` to check your messages and config.",
  incompatible_message: "The translation does not use the same variables and tags as its source message.",
  internal: "The Generic Translation API hit an internal error. Try again shortly; if it keeps happening, contact support.",
  network_error:
    "Could not reach the Generic Translation API. Check your connection and GENERIC_TRANSLATION_API_URL / `baseUrl` in generic-translation.config.json.",
};

const TIMEOUT_HINT =
  "The job is still running on the server. Check it with `generic-translation status <jobId>` and fetch results later with `generic-translation download`, or raise --timeout.";

function isApiLike(err: unknown): err is { message: string; status: number; code: string } {
  return (
    typeof err === "object" &&
    err !== null &&
    typeof (err as { status?: unknown }).status === "number" &&
    typeof (err as { message?: unknown }).message === "string"
  );
}

/** Convert anything thrown into a CliError with an exit code and a helpful hint. */
export function toCliError(err: unknown): CliError {
  if (err instanceof CliError) return err;
  if (isApiLike(err)) {
    const code = typeof err.code === "string" && err.code ? err.code : codeForStatus(err.status);
    if (code === "timeout") {
      return new CliError(err.message, { exitCode: EXIT.JOB, code, hint: TIMEOUT_HINT });
    }
    const exitCode = code === "unauthenticated" || code === "permission_missing" ? EXIT.AUTH : EXIT.API;
    const label = err.status > 0 ? `API error ${err.status} (${code})` : `API error (${code})`;
    return new CliError(`${label}: ${err.message}`, { exitCode, hint: API_HINTS[code], code });
  }
  if (err instanceof Error) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    if (err.name === "TypeError" && /fetch failed/i.test(err.message)) {
      const detail = cause?.code ?? cause?.message;
      return new CliError(`Network error${detail ? ` (${detail})` : ""}: could not reach the Generic Translation API.`, {
        exitCode: EXIT.API,
        hint: API_HINTS.network_error,
        code: "network_error",
      });
    }
    if (/timed? ?out/i.test(err.message)) {
      return new CliError(err.message, { exitCode: EXIT.JOB, code: "timeout", hint: TIMEOUT_HINT });
    }
    return new CliError(err.message, { exitCode: EXIT.FAILURE });
  }
  return new CliError(String(err));
}

function codeForStatus(status: number): string {
  switch (status) {
    case 400:
      return "invalid_request";
    case 401:
      return "unauthenticated";
    case 403:
      return "permission_missing";
    case 404:
      return "not_found";
    case 409:
      return "conflict";
    case 429:
      return "rate_limited";
    default:
      return status >= 500 ? "internal" : "error";
  }
}

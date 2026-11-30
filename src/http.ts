import { ApiError } from "./errors.js";

export interface RequestOptions {
  baseUrl: string;
  token?: string;
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  /** Return the raw text instead of parsed JSON. */
  raw?: boolean;
}

export const USER_AGENT = "generic-translation-cli";

export function buildUrl(baseUrl: string, pathname: string, query?: RequestOptions["query"]): string {
  const url = new URL(baseUrl.replace(/\/+$/, "") + (pathname.startsWith("/") ? pathname : `/${pathname}`));
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

/** Authenticated JSON request against the Generic Translation API. Throws ApiError on non-2xx. */
export async function apiRequest<T = unknown>(pathname: string, opts: RequestOptions): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json", "user-agent": USER_AGENT };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
  }
  const res = await fetch(buildUrl(opts.baseUrl, pathname, opts.query), { method: opts.method ?? "GET", headers, body });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  if (!res.ok) {
    const payload = (parsed ?? {}) as { error?: unknown; code?: unknown; message?: unknown };
    const message =
      typeof payload.error === "string" ? payload.error : typeof payload.message === "string" ? payload.message : text.slice(0, 200) || res.statusText;
    throw new ApiError(message, res.status, typeof payload.code === "string" ? payload.code : "");
  }
  if (opts.raw) return text as T;
  return (parsed === undefined ? (text as unknown) : parsed) as T;
}

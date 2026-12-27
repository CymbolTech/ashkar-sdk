import type { RequestContext } from "./types.js";

const SENSITIVE_KEYS =
  /^(authorization|cookie|set-cookie|password|passwd|secret|token|api[-_]?key|credit[-_]?card|national[-_]?code|email|phone)$/i;
const SECRET_TEXT = /\b(password|passwd|secret|token|api[_-]?key)\b(\s*[:=]\s*)[^\s,;]+/gi;
const SAFE_HEADERS = new Set([
  "accept",
  "accept-language",
  "content-type",
  "host",
  "referer",
  "user-agent",
  "x-request-id",
]);

export function scrubText(value: string, limit = 4096): string {
  return value.replace(SECRET_TEXT, "$1$2[Filtered]").slice(0, limit);
}

export function scrub(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[Truncated]";
  if (typeof value === "string") return scrubText(value);
  if (value === undefined) return undefined;
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => scrub(item, depth + 1));
  if (typeof value === "object") {
    const clean: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value).slice(0, 100)) {
      clean[key.slice(0, 128)] = SENSITIVE_KEYS.test(key) ? "[Filtered]" : scrub(item, depth + 1);
    }
    return clean;
  }
  return scrubText(String(value));
}

export function scrubHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const normalized = key.toLowerCase();
    if (SAFE_HEADERS.has(normalized)) clean[normalized] = scrubText(value, 1024);
  }
  return clean;
}

export function scrubQueryString(queryString = ""): string {
  return queryString
    .split("&")
    .filter(Boolean)
    .slice(0, 50)
    .map((part) => {
      const [key, value = ""] = part.split("=", 2);
      const normalized = key.toLowerCase();
      const filtered = /token|secret|password|passwd|api[_-]?key|key/.test(normalized);
      const safeValue = filtered ? "[Filtered]" : scrubText(value, 512);
      return safeValue ? `${key.slice(0, 128)}=${safeValue}` : key.slice(0, 128);
    })
    .join("&");
}

export function scrubRequest(request: RequestContext): RequestContext {
  const url = request.url?.split(/[?#]/, 1)[0];
  let queryString = request.queryString;
  if (request.url?.includes("?")) {
    const query = request.url.split("?", 2)[1]?.split("#", 1)[0] ?? "";
    queryString = scrubQueryString(query);
  } else if (queryString) {
    queryString = scrubQueryString(queryString);
  }
  return {
    ...(url ? { url: url.slice(0, 2048) } : {}),
    ...(request.method?.trim() ? { method: request.method.trim().toUpperCase().slice(0, 16) } : {}),
    ...(request.statusCode ? { statusCode: request.statusCode } : {}),
    ...(queryString ? { queryString } : {}),
    headers: scrubHeaders(request.headers),
    ...(request.route ? { route: request.route.trim().slice(0, 512) } : {}),
    ...(request.clientIp ? { clientIp: request.clientIp } : {}),
  };
}

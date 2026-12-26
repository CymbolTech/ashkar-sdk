import type { ErrorEvent, StackFrame } from "./types.js";

export const MAX_MESSAGE_LENGTH = 2_000;
export const ASHKAR_SDK_NAME = "@ashkarhq/browser";
export const ASHKAR_SDK_VERSION = "0.1.2";

interface UserAgentBrand {
  brand: string;
  version: string;
}

interface UserAgentDataLike {
  brands?: UserAgentBrand[];
  mobile?: boolean;
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<Record<string, unknown>>;
}

interface ConnectionLike {
  effectiveType?: string;
  type?: string;
  downlink?: number;
  downlinkMax?: number;
  rtt?: number;
  saveData?: boolean;
}

let highEntropyClientHints: Record<string, unknown> = {};

/** Prime optional User-Agent Client Hints without delaying event capture. */
export async function primeBrowserClientHints(): Promise<void> {
  if (typeof navigator === "undefined") return;
  const data = (navigator as Navigator & { userAgentData?: UserAgentDataLike }).userAgentData;
  if (!data?.getHighEntropyValues) return;
  try {
    highEntropyClientHints = await data.getHighEntropyValues([
      "architecture",
      "bitness",
      "fullVersionList",
      "model",
      "platformVersion",
      "wow64",
    ]);
  } catch {
    // Unsupported or policy-restricted hints are optional telemetry.
  }
}

export function uuid(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (character) =>
    (Number(character) ^ ((Math.random() * 16) >> (Number(character) / 4))).toString(16),
  );
}

export function scrub(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (!value || typeof value !== "object") return value;
  if (depth > 8) return "[Truncated]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => scrub(item, seen, depth + 1));

  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const runtimeBoolean =
      typeof item === "boolean" && (key === "mobile" || key === "cookieEnabled");
    if (
      !runtimeBoolean &&
      /password|secret|token|authorization|cookie|cardNumber|email|phone|mobile|nationalCode/i.test(
        key,
      )
    ) {
      output[key] = "[Filtered]";
    } else {
      output[key] = scrub(item, seen, depth + 1);
    }
  }
  return output;
}

export function safeUrl(input: string | undefined): string | undefined {
  if (!input) return undefined;
  try {
    const parsed = new URL(input, typeof window !== "undefined" ? window.location.href : undefined);
    parsed.search = "";
    parsed.hash = "";
    return parsed.href;
  } catch {
    return input.split(/[?#]/, 1)[0]?.slice(0, 2_000);
  }
}

export function safeNavigationUrl(input: string | undefined): string | undefined {
  if (!input) return undefined;
  try {
    const parsed = new URL(input, typeof window !== "undefined" ? window.location.href : undefined);
    parsed.search = "";
    return parsed.href;
  } catch {
    return input.split("?", 1)[0]?.slice(0, 2_000);
  }
}

function parseLocation(
  value: string,
): Pick<StackFrame, "filename" | "lineno" | "colno"> | undefined {
  const match = value.match(/^(.*?)(?::(\d+))(?::(\d+))$/);
  if (!match) return undefined;
  return {
    filename: safeUrl(match[1]),
    lineno: Number(match[2]),
    colno: Number(match[3]),
  };
}

export function parseStack(stack: string | undefined): StackFrame[] {
  if (!stack) return [];
  return stack
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line): StackFrame => {
      const chrome = line.match(/^at\s+(?:(.*?)\s+\()?(.+?)(?:\))?$/);
      const firefox = line.match(/^(.*?)@(.+)$/);
      const functionName = chrome?.[1] ?? firefox?.[1];
      const location = chrome?.[2] ?? firefox?.[2];
      const parsed = location ? parseLocation(location) : undefined;
      return {
        function: functionName?.trim() || undefined,
        filename: parsed?.filename,
        lineno: parsed?.lineno,
        colno: parsed?.colno,
        source: line.slice(0, MAX_MESSAGE_LENGTH),
      };
    })
    .filter((frame) => Boolean(frame.filename || frame.function || frame.lineno !== undefined));
}

export function errorToException(error: Error): ErrorEvent["exception"] {
  const frames = parseStack(error.stack);
  return {
    kind: error.name || "Error",
    value: error.message?.slice(0, MAX_MESSAGE_LENGTH),
    stacktrace: frames.length ? { frames } : undefined,
  };
}

/**
 * Request details carried by HTTP client errors. Axios errors keep the request config and the
 * response, so the event can name the failing request even though its stack only shows axios.
 * The query string is dropped like everywhere else.
 */
export function httpErrorRequest(error: unknown): ErrorEvent["request"] | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as {
    isAxiosError?: unknown;
    config?: { url?: unknown; baseURL?: unknown; method?: unknown };
    response?: { status?: unknown };
  };
  if (candidate.isAxiosError !== true || !candidate.config) return undefined;
  const { url, baseURL, method } = candidate.config;
  const target = joinRequestUrl(
    typeof baseURL === "string" ? baseURL : undefined,
    typeof url === "string" ? url : undefined,
  );
  if (!target) return undefined;
  const status = candidate.response?.status;
  return {
    url: safeUrl(target),
    method: typeof method === "string" && method ? method.toUpperCase() : "GET",
    statusCode: typeof status === "number" && status > 0 ? status : undefined,
  };
}

/** Same rule axios uses: a relative URL is appended to baseURL, an absolute one replaces it. */
function joinRequestUrl(baseURL: string | undefined, url: string | undefined): string | undefined {
  if (!baseURL || !url) return url || baseURL;
  if (/^([a-z][a-z\d+\-.]*:)?\/\//i.test(url)) return url;
  return `${baseURL.replace(/\/+$/, "")}/${url.replace(/^\/+/, "")}`;
}

export function formatValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(scrub(value)) ?? String(value);
  } catch {
    return String(value);
  }
}

export function browserContext(): Record<string, unknown> {
  if (typeof window === "undefined") return {};
  const navigatorWithHints = navigator as Navigator & {
    userAgentData?: UserAgentDataLike;
    deviceMemory?: number;
    connection?: ConnectionLike;
  };
  const userAgentData = navigatorWithHints.userAgentData;
  const connection = navigatorWithHints.connection;
  const browser = parseBrowser(navigator.userAgent, userAgentData?.brands);
  const os = parseOperatingSystem(navigator.userAgent, userAgentData?.platform);
  const timezone = safeTimezone();
  const smallestScreenSide = Math.min(window.screen.width, window.screen.height);
  const mobile = userAgentData?.mobile ?? /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
  const deviceType = mobile ? (smallestScreenSide >= 768 ? "tablet" : "mobile") : "desktop";
  return {
    browser: {
      name: browser.name,
      version: browser.version,
      userAgent: navigator.userAgent,
      language: navigator.language,
      platform: navigator.platform,
      vendor: navigator.vendor || undefined,
      online: navigator.onLine,
      cookieEnabled: navigator.cookieEnabled,
      doNotTrack: navigator.doNotTrack || undefined,
      userAgentData: userAgentData
        ? {
            brands: userAgentData.brands,
            mobile: userAgentData.mobile,
            platform: userAgentData.platform,
            ...highEntropyClientHints,
          }
        : undefined,
    },
    os,
    device: {
      type: deviceType,
      screenWidth: window.screen.width,
      screenHeight: window.screen.height,
      availableWidth: window.screen.availWidth,
      availableHeight: window.screen.availHeight,
      colorDepth: window.screen.colorDepth,
      pixelDepth: window.screen.pixelDepth,
      pixelRatio: window.devicePixelRatio,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      hardwareConcurrency: navigator.hardwareConcurrency || undefined,
      deviceMemoryGb: navigatorWithHints.deviceMemory,
      maxTouchPoints: navigator.maxTouchPoints,
    },
    page: {
      url: safeUrl(window.location.href),
      route: `${window.location.pathname}${window.location.hash}`,
      title: document.title || undefined,
      referrer: safeUrl(document.referrer),
      visibilityState: document.visibilityState,
    },
    locale: {
      language: navigator.language,
      languages: [...navigator.languages],
      timezone,
    },
    network: connection
      ? {
          effectiveType: connection.effectiveType,
          type: connection.type,
          downlinkMbps: connection.downlink,
          downlinkMaxMbps: connection.downlinkMax,
          rttMs: connection.rtt,
          saveData: connection.saveData,
          online: navigator.onLine,
        }
      : { online: navigator.onLine },
    sdk: {
      name: ASHKAR_SDK_NAME,
      version: ASHKAR_SDK_VERSION,
      integrations: ["errors", "breadcrumbs", "performance", "sessions"],
    },
  };
}

function parseBrowser(
  userAgent: string,
  brands: UserAgentBrand[] | undefined,
): { name: string; version?: string } {
  const meaningfulBrand = brands?.find(
    ({ brand }) => !isGreaseBrand(brand) && !/^Chromium$/i.test(brand.trim()),
  );
  if (meaningfulBrand) return { name: meaningfulBrand.brand, version: meaningfulBrand.version };
  for (const [name, pattern] of [
    ["Edge", /Edg\/([\d.]+)/],
    ["Opera", /(?:OPR|Opera)\/([\d.]+)/],
    ["Chrome", /(?:Chrome|CriOS)\/([\d.]+)/],
    ["Firefox", /(?:Firefox|FxiOS)\/([\d.]+)/],
    ["Safari", /Version\/([\d.]+).*Safari/],
  ] as const) {
    const match = userAgent.match(pattern);
    if (match) return { name, version: match[1] };
  }
  return { name: "Unknown" };
}

function isGreaseBrand(brand: string): boolean {
  return brand.replace(/[^a-z]/gi, "").toLowerCase() === "notabrand";
}

function parseOperatingSystem(
  userAgent: string,
  hintedPlatform: string | undefined,
): { name: string; version?: string } {
  const windows = userAgent.match(/Windows NT ([\d.]+)/);
  if (windows) return { name: "Windows", version: windows[1] };
  const android = userAgent.match(/Android ([\d.]+)/);
  if (android) return { name: "Android", version: android[1] };
  const ios = userAgent.match(/(?:iPhone OS|CPU OS) ([\d_]+)/);
  if (ios) return { name: "iOS", version: ios[1]?.replace(/_/g, ".") };
  const mac = userAgent.match(/Mac OS X ([\d_]+)/);
  if (mac) return { name: "macOS", version: mac[1]?.replace(/_/g, ".") };
  if (/Linux/i.test(userAgent)) return { name: "Linux" };
  return { name: hintedPlatform || "Unknown" };
}

function safeTimezone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

export function requestDetails(
  input: RequestInfo | URL,
  init?: RequestInit,
): { url?: string; method?: string } {
  const request = typeof Request !== "undefined" && input instanceof Request ? input : undefined;
  const url = safeUrl(
    typeof input === "string" ? input : input instanceof URL ? input.href : request?.url,
  );
  const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
  return { url, method };
}

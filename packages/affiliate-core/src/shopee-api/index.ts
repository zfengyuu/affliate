// @ts-expect-error Node's source runner loads workspace TypeScript directly; the affiliate-core NodeNext config requires explicit import extensions.
import { canonicalizeShopeeUrl } from "../canonicalize.ts";

export const SHOPEE_AFFILIATE_GRAPHQL_ENDPOINT = "https://open-api.affiliate.shopee.vn/graphql";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_SUB_IDS = 5;
const MAX_SUB_ID_LENGTH = 64;
const SUB_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const ALLOWED_SHORT_LINK_HOSTS = new Set([
  "shope.ee",
  "s.shopee.vn",
  "shopee.vn",
  "www.shopee.vn",
]);

export type ShopeeApiErrorCode =
  | "BACKEND_RUNTIME_REQUIRED"
  | "CREDENTIALS_NOT_CONFIGURED"
  | "CREDENTIAL_PROVIDER_UNAVAILABLE"
  | "INVALID_ORIGIN_URL"
  | "INVALID_SUB_IDS"
  | "AUTHORIZATION_UNAVAILABLE"
  | "NETWORK_ERROR"
  | "RATE_LIMITED"
  | "CREDENTIALS_REJECTED"
  | "SERVICE_UNAVAILABLE"
  | "API_ERROR"
  | "INVALID_RESPONSE";

export interface ShopeeApiError {
  code: ShopeeApiErrorCode;
  message: string;
  retryable: boolean;
}

export interface ShopeeShortLink {
  shortLink: string;
  canonicalUrl: string;
  attribution: "UNVERIFIED";
  variantWarning?: string;
}

export type ShopeeShortLinkResult =
  | { ok: true; data: ShopeeShortLink }
  | { ok: false; error: ShopeeApiError };

/**
 * Backend-only boundary to the OS secure-store signer. The implementation
 * reads app ID/secret from the platform credential store, signs the exact
 * request body, and returns only the Authorization header. It must never
 * return raw credentials or log them. This package has no production provider,
 * so the adapter remains disabled unless the trusted host injects one.
 */
export interface ShopeeAuthorizationProvider {
  createAuthorization(input: { requestBody: string; timestampSeconds: number }): Promise<string | null>;
}

export type ShopeeFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface ShopeeOpenApiAdapter {
  generateShortLink(input: { originUrl: unknown; subIds?: unknown }): Promise<ShopeeShortLinkResult>;
}

export interface ShopeeOpenApiDependencies {
  authorizationProvider?: ShopeeAuthorizationProvider;
  fetcher?: ShopeeFetch;
  now?: () => number;
}

function error(code: ShopeeApiErrorCode): ShopeeShortLinkResult {
  const messages: Record<ShopeeApiErrorCode, { message: string; retryable: boolean }> = {
    BACKEND_RUNTIME_REQUIRED: {
      message: "Shopee API authorization is restricted to the trusted backend runtime.",
      retryable: false,
    },
    CREDENTIALS_NOT_CONFIGURED: {
      message: "Configure Shopee Open API credentials through the secure credential provider before enabling this adapter.",
      retryable: false,
    },
    CREDENTIAL_PROVIDER_UNAVAILABLE: {
      message: "The secure credential provider is unavailable. Unlock or reconnect the platform credential store, then retry.",
      retryable: true,
    },
    INVALID_ORIGIN_URL: {
      message: "Provide a supported direct Shopee product URL; unresolved short links cannot be sent to the Open API.",
      retryable: false,
    },
    INVALID_SUB_IDS: {
      message: "Use at most five non-empty sub IDs containing ASCII letters, digits, underscores, or hyphens (up to 64 characters each).",
      retryable: false,
    },
    AUTHORIZATION_UNAVAILABLE: {
      message: "The secure credential provider could not create an API authorization header. Check the saved Shopee API credentials.",
      retryable: false,
    },
    NETWORK_ERROR: {
      message: "Shopee Open API could not be reached. Check the network and retry.",
      retryable: true,
    },
    RATE_LIMITED: {
      message: "Shopee Open API rate-limited this request. Wait before retrying.",
      retryable: true,
    },
    CREDENTIALS_REJECTED: {
      message: "Shopee rejected the Open API credentials. Check app access and update them in the secure credential provider.",
      retryable: false,
    },
    SERVICE_UNAVAILABLE: {
      message: "Shopee Open API is temporarily unavailable. Retry later.",
      retryable: true,
    },
    API_ERROR: {
      message: "Shopee Open API returned an error. Check API access and retry if appropriate.",
      retryable: false,
    },
    INVALID_RESPONSE: {
      message: "Shopee Open API returned an invalid or unsupported response.",
      retryable: false,
    },
  };
  return { ok: false, error: { code, ...messages[code] } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateSubIds(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_SUB_IDS) return null;
  if (!value.every((subId) =>
    typeof subId === "string" && subId.length <= MAX_SUB_ID_LENGTH && SUB_ID_PATTERN.test(subId)
  )) return null;
  return value as string[];
}

function buildMutation(originUrl: string, subIds: string[]): string {
  const subIdsArgument = subIds.length === 0 ? "" : `, subIds: ${JSON.stringify(subIds)}`;
  return `mutation { generateShortLink(input: { originUrl: ${JSON.stringify(originUrl)}${subIdsArgument} }) { shortLink } }`;
}

function hasRateLimitGraphQLError(payload: Record<string, unknown>): boolean {
  if (!Array.isArray(payload.errors)) return false;
  return payload.errors.some((entry) => {
    if (!isRecord(entry) || !isRecord(entry.extensions)) return false;
    const code = entry.extensions.code;
    return typeof code === "string" && ["RATE_LIMITED", "THROTTLED", "TOO_MANY_REQUESTS"].includes(code.toUpperCase());
  });
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && Number(declaredLength) > MAX_RESPONSE_BYTES) {
    throw new RangeError("response size limit");
  }
  if (response.body === null) throw new TypeError("missing response body");

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new RangeError("response size limit");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
}

function isAllowedShortLink(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2_048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.port === "" &&
      url.hash === "" &&
      ALLOWED_SHORT_LINK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function inBrowserRuntime(): boolean {
  return typeof window !== "undefined" && typeof window.document !== "undefined";
}

/**
 * Create a Shopee Affiliate GraphQL adapter. It is deliberately unavailable
 * in browser/WebView runtimes and without an injected secure-store signer.
 */
export function createShopeeOpenApiAdapter(
  dependencies: ShopeeOpenApiDependencies = {},
): ShopeeOpenApiAdapter {
  const fetcher = dependencies.fetcher ?? globalThis.fetch?.bind(globalThis);
  const now = dependencies.now ?? Date.now;

  return {
    async generateShortLink(input) {
      if (inBrowserRuntime()) return error("BACKEND_RUNTIME_REQUIRED");
      if (dependencies.authorizationProvider === undefined || fetcher === undefined) {
        return error("CREDENTIALS_NOT_CONFIGURED");
      }

      const canonical = canonicalizeShopeeUrl(input.originUrl);
      if (!canonical.ok) return error("INVALID_ORIGIN_URL");
      const subIds = validateSubIds(input.subIds);
      if (subIds === null) return error("INVALID_SUB_IDS");

      const timestampSeconds = Math.floor(now() / 1_000);
      if (!Number.isSafeInteger(timestampSeconds) || timestampSeconds <= 0) {
        return error("AUTHORIZATION_UNAVAILABLE");
      }

      const requestBody = JSON.stringify({
        query: buildMutation(canonical.canonicalUrl, subIds),
      });

      let authorization: string | null;
      try {
        authorization = await dependencies.authorizationProvider.createAuthorization({
          requestBody,
          timestampSeconds,
        });
      } catch {
        return error("CREDENTIAL_PROVIDER_UNAVAILABLE");
      }
      if (authorization === null || authorization.trim().length === 0) {
        return error("CREDENTIALS_NOT_CONFIGURED");
      }
      // Prevent header injection and accidental raw multi-line credential output.
      if (authorization.length > 2_048 || /[\r\n]/u.test(authorization)) {
        return error("AUTHORIZATION_UNAVAILABLE");
      }

      let response: Response;
      try {
        response = await fetcher(SHOPEE_AFFILIATE_GRAPHQL_ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: authorization,
            "Content-Type": "application/json",
          },
          body: requestBody,
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        return error("NETWORK_ERROR");
      }

      if (response.status === 429) return error("RATE_LIMITED");
      if (response.status === 401 || response.status === 403) return error("CREDENTIALS_REJECTED");
      if (response.status >= 500) return error("SERVICE_UNAVAILABLE");
      if (!response.ok) return error("API_ERROR");

      let payload: unknown;
      try {
        payload = await readBoundedJson(response);
      } catch {
        return error("INVALID_RESPONSE");
      }
      if (!isRecord(payload)) return error("INVALID_RESPONSE");
      if (hasRateLimitGraphQLError(payload)) return error("RATE_LIMITED");
      if (Array.isArray(payload.errors) && payload.errors.length > 0) return error("API_ERROR");

      const data = payload.data;
      if (!isRecord(data) || !isRecord(data.generateShortLink)) return error("INVALID_RESPONSE");
      const shortLink = data.generateShortLink.shortLink;
      if (!isAllowedShortLink(shortLink)) return error("INVALID_RESPONSE");

      return {
        ok: true,
        data: {
          shortLink,
          canonicalUrl: canonical.canonicalUrl,
          attribution: "UNVERIFIED",
          ...(canonical.warnings[0] === undefined ? {} : { variantWarning: canonical.warnings[0].message }),
        },
      };
    },
  };
}

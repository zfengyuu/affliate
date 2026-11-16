/// <reference types="node" />

import { Resolver as SystemDnsResolver } from "node:dns/promises";
import type { RequestOptions as HttpRequestOptions } from "node:http";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";

export const SHOPEE_RESOLVER_LIMITS = Object.freeze({
  maxRedirects: 3,
  totalTimeoutMs: 5_000,
  maxResponseBytes: 64 * 1024,
  maxUrlLength: 8_192,
  maxHeaderBytes: 16 * 1024,
});

const ALLOWED_HOSTS = new Set(["shopee.vn", "www.shopee.vn", "s.shopee.vn"]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HEAD_FALLBACK_STATUSES = new Set([405, 501]);
const CREDENTIAL_QUERY_FRAGMENTS = [
  "token",
  "auth",
  "password",
  "passwd",
  "cookie",
  "session",
  "secret",
  "signature",
  "credential",
  "apikey",
  "accesskey",
  "privatekey",
  "clientkey",
  "bearer",
  "jwt",
] as const;

export type ResolverErrorCode =
  | "INVALID_INPUT"
  | "MALFORMED_URL"
  | "UNSUPPORTED_SCHEME"
  | "UNSUPPORTED_HOST"
  | "CREDENTIALS_NOT_ALLOWED"
  | "NON_DEFAULT_PORT"
  | "DNS_FAILED"
  | "FORBIDDEN_ADDRESS"
  | "INVALID_REDIRECT"
  | "REDIRECT_LOOP"
  | "TOO_MANY_REDIRECTS"
  | "TIMEOUT"
  | "RESPONSE_TOO_LARGE"
  | "INVALID_RESPONSE"
  | "REQUEST_FAILED"
  | "HTTP_ERROR";

export type ShopeeResolveResult =
  | {
      ok: true;
      final_url: string;
      redirects_followed: number;
      final_method: "HEAD" | "GET";
    }
  | { ok: false; error: ResolverErrorCode };

export interface ResolverAddress {
  address: string;
  family: number;
}

export interface PinnedHopRequest {
  url: URL;
  address: string;
  family: 4 | 6;
  method: "HEAD" | "GET";
  max_response_bytes: number;
  signal: AbortSignal;
}

export interface HopResponse {
  status_code: number;
  location: string | null;
  bytes_read: number;
}

export interface ResolverDependencies {
  resolve_addresses(hostname: string, signal: AbortSignal): Promise<readonly ResolverAddress[]>;
  request(request: PinnedHopRequest): Promise<HopResponse>;
}

class ResolverFailure extends Error {
  readonly code: ResolverErrorCode;

  constructor(code: ResolverErrorCode) {
    super(code);
    this.name = "ResolverFailure";
    this.code = code;
  }
}

function failure(error: ResolverErrorCode): ShopeeResolveResult {
  return { ok: false, error };
}

function containsUnsafeUrlCharacters(value: string): boolean {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x20 || codePoint === 0x7f || character === "\\";
  });
}

function parseTarget(input: unknown): URL | ResolverErrorCode {
  if (typeof input !== "string") return "INVALID_INPUT";
  if (input.length === 0 || input.length > SHOPEE_RESOLVER_LIMITS.maxUrlLength) return "INVALID_INPUT";
  if (input.trim() !== input || containsUnsafeUrlCharacters(input)) return "MALFORMED_URL";

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return "MALFORMED_URL";
  }
  if (url.protocol !== "https:") return "UNSUPPORTED_SCHEME";
  if (url.username !== "" || url.password !== "") return "CREDENTIALS_NOT_ALLOWED";
  if ([...url.searchParams.keys()].some((key) => {
    const lowercase = key.toLowerCase();
    const normalized = lowercase.replace(/[^a-z0-9]/gu, "");
    const tokens = lowercase.split(/[^a-z0-9]+/u).filter(Boolean);
    const signatureToken = normalized === "sig" || normalized.startsWith("sig") || normalized.endsWith("sig");
    return signatureToken
      || tokens.includes("key")
      || CREDENTIAL_QUERY_FRAGMENTS.some((fragment) => normalized.includes(fragment));
  })) {
    return "CREDENTIALS_NOT_ALLOWED";
  }
  // WHATWG URL normalizes the explicit default :443 to an empty port.
  if (url.port !== "") return "NON_DEFAULT_PORT";
  if (!ALLOWED_HOSTS.has(url.hostname)) return "UNSUPPORTED_HOST";
  url.hash = "";
  return url;
}

const IPV4_DENY_CIDRS = [
  "0.0.0.0/8", // this network / unspecified
  "10.0.0.0/8", // RFC 1918
  "100.64.0.0/10", // shared / carrier-grade NAT
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local and cloud metadata services
  "172.16.0.0/12", // RFC 1918
  "192.0.0.0/24", // IETF special-purpose assignments
  "192.0.2.0/24", // documentation
  "192.31.196.0/24", // AS112 special purpose
  "192.52.193.0/24", // AMT special purpose
  "192.88.99.0/24", // deprecated 6to4 relay anycast
  "192.168.0.0/16", // RFC 1918
  "192.175.48.0/24", // AS112 special purpose
  "198.18.0.0/15", // benchmarking
  "198.51.100.0/24", // documentation
  "203.0.113.0/24", // documentation
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved, including limited broadcast
] as const;

const IPV6_DENY_CIDRS = [
  "::/128", // unspecified
  "::1/128", // loopback
  "::ffff:0:0/96", // IPv4-mapped; reject all mapped forms
  "64:ff9b::/96", // well-known IPv4/IPv6 translation
  "64:ff9b:1::/48", // local-use IPv4/IPv6 translation
  "100::/64", // discard-only
  "100:0:0:1::/64", // dummy prefix
  "2001::/23", // IETF protocol assignments, including transition mechanisms
  "2001:db8::/32", // documentation
  "2002::/16", // 6to4 transition
  "3fff::/20", // documentation
  "2620:4f:8000::/48", // AS112 special purpose
  "5f00::/16", // segment routing special purpose
  "fc00::/7", // unique-local
  "fe80::/10", // link-local
  "ff00::/8", // multicast
] as const;

function parseIpv4(address: string): bigint | null {
  if (isIP(address) !== 4) return null;
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return octets.reduce((value, octet) => (value << 8n) | BigInt(octet), 0n);
}

function parseIpv6(address: string): bigint | null {
  if (isIP(address) !== 6 || address.includes("%")) return null;
  let normalized = address.toLowerCase();

  // Convert an IPv4 dotted tail into the final two hexadecimal words first.
  const ipv4TailIndex = normalized.lastIndexOf(":");
  if (normalized.includes(".")) {
    const dottedTail = normalized.slice(ipv4TailIndex + 1);
    const ipv4 = parseIpv4(dottedTail);
    if (ipv4 === null) return null;
    const high = Number((ipv4 >> 16n) & 0xffffn).toString(16);
    const low = Number(ipv4 & 0xffffn).toString(16);
    normalized = `${normalized.slice(0, ipv4TailIndex + 1)}${high}:${low}`;
  }

  const compressionIndex = normalized.indexOf("::");
  if (compressionIndex !== normalized.lastIndexOf("::")) return null;
  const compressed = compressionIndex >= 0;
  const leftText = compressed ? normalized.slice(0, compressionIndex) : normalized;
  const rightText = compressed ? normalized.slice(compressionIndex + 2) : "";
  const left = leftText === "" ? [] : leftText.split(":");
  const right = rightText === "" ? [] : rightText.split(":");
  const omitted = 8 - left.length - right.length;
  if ((compressed && omitted < 1) || (!compressed && omitted !== 0)) return null;
  const words = [...left, ...Array.from({ length: omitted }, () => "0"), ...right];
  if (words.length !== 8 || words.some((word) => !/^[\da-f]{1,4}$/u.test(word))) return null;
  return words.reduce((value, word) => (value << 16n) | BigInt(`0x${word}`), 0n);
}

function parseCidr(cidr: string): { network: bigint; prefix: number; width: number } {
  const [address, prefixText] = cidr.split("/");
  const width = address?.includes(":") ? 128 : 32;
  const network = width === 128 ? parseIpv6(address ?? "") : parseIpv4(address ?? "");
  if (network === null || prefixText === undefined) throw new Error("Invalid built-in CIDR");
  return { network, prefix: Number(prefixText), width };
}

function matchesCidr(address: bigint, cidr: string): boolean {
  const parsed = parseCidr(cidr);
  const shift = BigInt(parsed.width - parsed.prefix);
  return (address >> shift) === (parsed.network >> shift);
}

function isGloballyRoutable(address: string, family: number): address is string {
  if (family === 4) {
    const numeric = parseIpv4(address);
    return numeric !== null && !IPV4_DENY_CIDRS.some((cidr) => matchesCidr(numeric, cidr));
  }
  if (family === 6) {
    const numeric = parseIpv6(address);
    // Permit only global-unicast space, then reject known special-purpose and
    // transition ranges. Mapped IPv4, NAT64 and unknown non-global ranges fail closed.
    return numeric !== null
      && matchesCidr(numeric, "2000::/3")
      && !IPV6_DENY_CIDRS.some((cidr) => matchesCidr(numeric, cidr));
  }
  return false;
}

function validateAnswers(addresses: readonly ResolverAddress[]): ResolverAddress | ResolverErrorCode {
  if (addresses.length === 0 || addresses.length > 64) return "DNS_FAILED";
  for (const candidate of addresses) {
    if (!isGloballyRoutable(candidate.address, candidate.family)) return "FORBIDDEN_ADDRESS";
  }
  return addresses[0] ?? "DNS_FAILED";
}

function withAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new ResolverFailure("TIMEOUT"));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ResolverFailure("TIMEOUT"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

function normalizeLocation(location: string, current: URL): URL | ResolverErrorCode {
  if (location.length === 0 || location.length > SHOPEE_RESOLVER_LIMITS.maxUrlLength) return "INVALID_REDIRECT";
  if (location.trim() !== location || containsUnsafeUrlCharacters(location)) return "INVALID_REDIRECT";
  let target: URL;
  try {
    target = new URL(location, current);
  } catch {
    return "INVALID_REDIRECT";
  }
  return parseTarget(target.href);
}

async function resolveWithDependencies(
  input: unknown,
  dependencies: ResolverDependencies,
  timeoutMs: number,
): Promise<ShopeeResolveResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const initialTarget = parseTarget(input);
  if (typeof initialTarget === "string") {
    clearTimeout(timeout);
    return failure(initialTarget);
  }
  let current: URL = initialTarget;

  const visited = new Set<string>([current.href]);
  let redirectsFollowed = 0;

  try {
    for (;;) {
      if (controller.signal.aborted) return failure("TIMEOUT");

      let answers: readonly ResolverAddress[];
      try {
        answers = await withAbort(dependencies.resolve_addresses(current.hostname, controller.signal), controller.signal);
      } catch (error) {
        return failure(error instanceof ResolverFailure ? error.code : "DNS_FAILED");
      }

      const pin = validateAnswers(answers);
      if (typeof pin === "string") return failure(pin);
      const requestUrl = current;

      const request = async (method: "HEAD" | "GET"): Promise<HopResponse | ResolverErrorCode> => {
        try {
          const response = await withAbort(dependencies.request({
            url: requestUrl,
            address: pin.address,
            family: pin.family as 4 | 6,
            method,
            max_response_bytes: SHOPEE_RESOLVER_LIMITS.maxResponseBytes,
            signal: controller.signal,
          }), controller.signal);
          if (!Number.isInteger(response.status_code) || response.status_code < 100 || response.status_code > 599) {
            return "INVALID_RESPONSE";
          }
          if (!Number.isInteger(response.bytes_read) || response.bytes_read < 0) return "INVALID_RESPONSE";
          if (response.bytes_read > SHOPEE_RESOLVER_LIMITS.maxResponseBytes) return "RESPONSE_TOO_LARGE";
          return response;
        } catch (error) {
          return error instanceof ResolverFailure ? error.code : controller.signal.aborted ? "TIMEOUT" : "REQUEST_FAILED";
        }
      };

      let method: "HEAD" | "GET" = "HEAD";
      let responseOrError = await request(method);
      if (typeof responseOrError === "string") return failure(responseOrError);
      if (HEAD_FALLBACK_STATUSES.has(responseOrError.status_code)) {
        method = "GET";
        responseOrError = await request(method); // same vetted DNS pin; same total deadline
        if (typeof responseOrError === "string") return failure(responseOrError);
      }

      const response = responseOrError;
      if (REDIRECT_STATUSES.has(response.status_code)) {
        if (response.location === null) return failure("INVALID_REDIRECT");
        if (redirectsFollowed >= SHOPEE_RESOLVER_LIMITS.maxRedirects) return failure("TOO_MANY_REDIRECTS");
        const next = normalizeLocation(response.location, requestUrl);
        if (typeof next === "string") return failure(next);
        if (visited.has(next.href)) return failure("REDIRECT_LOOP");
        visited.add(next.href);
        current = next;
        redirectsFollowed += 1;
        continue;
      }

      if (response.status_code < 200 || response.status_code >= 300) return failure("HTTP_ERROR");
      if (controller.signal.aborted) return failure("TIMEOUT");
      return {
        ok: true,
        final_url: requestUrl.href,
        redirects_followed: redirectsFollowed,
        final_method: method,
      };
    }
  } finally {
    clearTimeout(timeout);
  }
}

type HttpsRequestFunction = typeof httpsRequest;

/**
 * Build the production transport; the optional requester seam exists so tests
 * can inspect pinned lookup/TLS options without opening a socket.
 */
export function createPinnedHttpsTransport(requester: HttpsRequestFunction = httpsRequest): ResolverDependencies["request"] {
  return (hop) => {
    const validatedUrl = parseTarget(hop.url.href);
    if (typeof validatedUrl === "string") return Promise.reject(new ResolverFailure(validatedUrl));
    if (validatedUrl.href !== hop.url.href || !isGloballyRoutable(hop.address, hop.family)) {
      return Promise.reject(new ResolverFailure("FORBIDDEN_ADDRESS"));
    }

    return new Promise<HopResponse>((resolve, reject) => {
      const pinnedLookup: NonNullable<HttpRequestOptions["lookup"]> = (hostname, options, callback) => {
        if (hostname.toLowerCase() !== hop.url.hostname) {
          const error = Object.assign(new Error("Lookup host mismatch"), { code: "EHOSTUNREACH" });
          callback(error, "", 0);
          return;
        }
        if (typeof options === "object" && options.all) {
          callback(null, [{ address: hop.address, family: hop.family }]);
          return;
        }
        callback(null, hop.address, hop.family);
      };

      let settled = false;
      const finish = (error?: unknown, response?: HopResponse) => {
        if (settled) return;
        settled = true;
        hop.signal.removeEventListener("abort", onAbort);
        if (error !== undefined) reject(error);
        else if (response !== undefined) resolve(response);
        else reject(new ResolverFailure("INVALID_RESPONSE"));
      };
      const onAbort = () => finish(new ResolverFailure("TIMEOUT"));
      if (hop.signal.aborted) {
        finish(new ResolverFailure("TIMEOUT"));
        return;
      }
      hop.signal.addEventListener("abort", onAbort, { once: true });

      const request = requester({
        hostname: hop.url.hostname,
        port: 443,
        servername: hop.url.hostname,
        method: hop.method,
        path: `${hop.url.pathname}${hop.url.search}`,
        agent: false,
        rejectUnauthorized: true,
        lookup: pinnedLookup,
        signal: hop.signal,
        maxHeaderSize: SHOPEE_RESOLVER_LIMITS.maxHeaderBytes,
      }, (response) => {
        const locationHeader = response.headers.location;
        const location = typeof locationHeader === "string" ? locationHeader : null;
        let bytesRead = 0;
        const contentLengthHeader = response.headers["content-length"];
        if (hop.method === "GET" && contentLengthHeader !== undefined) {
          if (typeof contentLengthHeader !== "string" || !/^\d+$/u.test(contentLengthHeader)) {
            response.destroy();
            finish(new ResolverFailure("INVALID_RESPONSE"));
            return;
          }
          if (Number(contentLengthHeader) > hop.max_response_bytes) {
            response.destroy();
            finish(new ResolverFailure("RESPONSE_TOO_LARGE"));
            return;
          }
        }
        response.on("data", (chunk: Uint8Array) => {
          bytesRead += chunk.byteLength;
          if (bytesRead > hop.max_response_bytes) {
            response.destroy();
            finish(new ResolverFailure("RESPONSE_TOO_LARGE"));
          }
        });
        response.on("aborted", () => finish(new ResolverFailure("REQUEST_FAILED")));
        response.on("error", (error: Error) => finish(error));
        response.on("end", () => finish(undefined, {
          status_code: response.statusCode ?? 0,
          location,
          bytes_read: bytesRead,
        }));
      });
      request.on("error", (error) => finish(error));
      request.end();
    });
  };
}

/** Internal dependency seam for tests. Timeout overrides can only tighten the production 5s cap. */
export function createShopeeUrlResolver(
  dependencies: ResolverDependencies,
  options: { timeout_ms?: number } = {},
): (input: unknown) => Promise<ShopeeResolveResult> {
  const requestedTimeout = options.timeout_ms ?? SHOPEE_RESOLVER_LIMITS.totalTimeoutMs;
  const timeoutMs = Number.isFinite(requestedTimeout)
    ? Math.max(1, Math.min(Math.floor(requestedTimeout), SHOPEE_RESOLVER_LIMITS.totalTimeoutMs))
    : SHOPEE_RESOLVER_LIMITS.totalTimeoutMs;
  return (input) => resolveWithDependencies(input, dependencies, timeoutMs);
}

async function resolveSystemAddresses(hostname: string, signal: AbortSignal): Promise<readonly ResolverAddress[]> {
  if (signal.aborted) throw new ResolverFailure("TIMEOUT");
  const resolver = new SystemDnsResolver();
  const cancel = () => resolver.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) {
      resolver.cancel();
      throw new ResolverFailure("TIMEOUT");
    }
    const [ipv4, ipv6] = await Promise.allSettled([
      resolver.resolve4(hostname),
      resolver.resolve6(hostname),
    ]);
    if (signal.aborted) throw new ResolverFailure("TIMEOUT");

    const addresses: ResolverAddress[] = [];
    for (const [family, result] of [[4, ipv4], [6, ipv6]] as const) {
      if (result.status === "fulfilled") {
        for (const address of result.value) addresses.push({ address, family });
        continue;
      }
      const code = (result.reason as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "ENODATA") throw result.reason;
    }
    return addresses;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

const productionResolver = createShopeeUrlResolver({
  resolve_addresses: resolveSystemAddresses,
  request: createPinnedHttpsTransport(),
});

/** Resolve a supported Shopee short URL with bounded redirects and DNS pinning. */
export function resolveShopeeShortLink(input: unknown): Promise<ShopeeResolveResult> {
  return productionResolver(input);
}

/** Rewrite supported Shopee product links in user-provided text without network access. */

import { convertAffiliateLink } from "./converters/index.ts";
import { parseShopeeUrl } from "./parser.ts";

export const MAX_MESSAGE_LENGTH = 100_000;
const SHOPEE_HOSTS = new Set(["shopee.vn", "www.shopee.vn", "s.shopee.vn"]);
const URL_TOKEN_PATTERN = /https?:\/\/[^\s<>"'`]+|https?%3a%2f%2f[^\s<>"'`]+/giu;
const TRAILING_PROSE_PUNCTUATION = new Set([
  ".",
  ",",
  ";",
  ":",
  "!",
  "?",
  "…",
  '"',
  "'",
  "”",
  "’",
  "»",
]);

export interface MessageRewriteOptions {
  affiliateId: string;
  subId: string;
}

export type MessageLinkReason =
  | "NON_SHOPEE_URL"
  | "UNSUPPORTED_SHOPEE_URL"
  | "CONVERSION_FAILED";

export interface MessageLinkOccurrence {
  /** UTF-16 source offsets for this exact URL token, including its punctuation. */
  start: number;
  end: number;
  originalUrl: string;
  candidateUrl: string;
  isShopeeUrl: boolean;
  status: "converted" | "unchanged";
  replacementUrl?: string;
  reason?: MessageLinkReason;
  detail?: string;
  warnings: string[];
}

export type MessageRewriteResult =
  | {
      ok: true;
      originalText: string;
      rewrittenText: string;
      links: MessageLinkOccurrence[];
      convertedCount: number;
      unchangedShopeeCount: number;
    }
  | {
      ok: false;
      error: "MESSAGE_TOO_LONG";
      originalText: string;
      rewrittenText: string;
      links: [];
      convertedCount: 0;
      unchangedShopeeCount: 0;
    };

interface UrlToken {
  start: number;
  end: number;
  originalUrl: string;
  candidateUrl: string;
  trailingPunctuation: string;
}

export interface MessageUrlToken {
  start: number;
  end: number;
  originalUrl: string;
  candidateUrl: string;
}

function countCharacter(value: string, character: string): number {
  return [...value].filter((part) => part === character).length;
}

function getCandidateEnd(rawUrl: string): number {
  let end = rawUrl.length;
  while (end > 0 && TRAILING_PROSE_PUNCTUATION.has(rawUrl[end - 1] ?? "")) end -= 1;

  // A sentence may wrap a URL in parentheses or brackets. Keep balanced
  // delimiters that belong to the URL, while leaving unmatched closers in prose.
  for (const [opening, closing] of [
    ["(", ")"],
    ["[", "]"],
    ["{", "}"],
  ]) {
    const candidate = rawUrl.slice(0, end);
    let unmatchedClosers = countCharacter(candidate, closing) - countCharacter(candidate, opening);
    while (end > 0 && rawUrl[end - 1] === closing && unmatchedClosers > 0) {
      end -= 1;
      unmatchedClosers -= 1;
    }
  }
  return end;
}

function scanUrlTokens(text: string): UrlToken[] {
  const tokens: UrlToken[] = [];
  for (const match of text.matchAll(URL_TOKEN_PATTERN)) {
    const originalUrl = match[0];
    const start = match.index;
    const candidateEnd = getCandidateEnd(originalUrl);
    tokens.push({
      start,
      end: start + originalUrl.length,
      originalUrl,
      candidateUrl: originalUrl.slice(0, candidateEnd),
      trailingPunctuation: originalUrl.slice(candidateEnd),
    });
  }
  return tokens;
}

/** Extract URL token boundaries using the same scanner as the converter preview. */
export function extractMessageUrlTokens(text: string): MessageUrlToken[] {
  return scanUrlTokens(text).map(({ start, end, originalUrl, candidateUrl }) => ({
    start,
    end,
    originalUrl,
    candidateUrl,
  }));
}

function isShopeeUrl(input: string): boolean {
  try {
    return SHOPEE_HOSTS.has(new URL(input).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function decideLink(token: UrlToken, options: MessageRewriteOptions): MessageLinkOccurrence {
  const shopeeUrl = isShopeeUrl(token.candidateUrl);
  const occurrence: MessageLinkOccurrence = {
    start: token.start,
    end: token.end,
    originalUrl: token.originalUrl,
    candidateUrl: token.candidateUrl,
    isShopeeUrl: shopeeUrl,
    status: "unchanged",
    warnings: [],
  };

  if (!shopeeUrl) {
    return { ...occurrence, reason: "NON_SHOPEE_URL" };
  }

  const parsed = parseShopeeUrl(token.candidateUrl);
  if (!parsed.ok || parsed.format === "AN_REDIR") {
    return { ...occurrence, reason: "UNSUPPORTED_SHOPEE_URL" };
  }

  const conversion = convertAffiliateLink({
    mode: "DRAFT_AN_REDIR",
    originalUrl: token.candidateUrl,
    affiliateId: options.affiliateId.trim(),
    subId: options.subId.trim(),
  });
  if (!conversion.ok) {
    return {
      ...occurrence,
      reason: "CONVERSION_FAILED",
      detail: conversion.error,
    };
  }
  if (conversion.data.mode !== "DRAFT_AN_REDIR" || conversion.data.status !== "READY") {
    return { ...occurrence, reason: "CONVERSION_FAILED" };
  }

  return {
    ...occurrence,
    status: "converted",
    replacementUrl: conversion.data.generated.affiliateUrl,
    warnings: conversion.data.generated.variantWarning
      ? [conversion.data.generated.variantWarning]
      : [],
  };
}

/**
 * Build a dry-run replacement from source offsets. Rebuilding from the original
 * slices keeps duplicate and prefix-overlapping URL occurrences independent.
 */
export function rewriteMessageUrls(
  originalText: string,
  options: MessageRewriteOptions,
): MessageRewriteResult {
  if (originalText.length > MAX_MESSAGE_LENGTH) {
    return {
      ok: false,
      error: "MESSAGE_TOO_LONG",
      originalText,
      rewrittenText: originalText,
      links: [],
      convertedCount: 0,
      unchangedShopeeCount: 0,
    };
  }

  const tokens = scanUrlTokens(originalText);
  const links = tokens.map((token) => decideLink(token, options));
  let rewrittenText = "";
  let cursor = 0;
  for (const [index, token] of tokens.entries()) {
    const link = links[index];
    rewrittenText += originalText.slice(cursor, token.start);
    rewrittenText += link?.replacementUrl
      ? `${link.replacementUrl}${token.trailingPunctuation}`
      : token.originalUrl;
    cursor = token.end;
  }
  rewrittenText += originalText.slice(cursor);

  return {
    ok: true,
    originalText,
    rewrittenText,
    links,
    convertedCount: links.filter((link) => link.status === "converted").length,
    unchangedShopeeCount: links.filter((link) => link.isShopeeUrl && link.status === "unchanged").length,
  };
}

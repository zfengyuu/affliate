import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Compute the SHA-256 digest formula published in Zalo's GMF webhook docs.
 * This intentionally does not parse the HTTP signature header or canonicalize
 * JSON; those wire details must be confirmed before production use.
 */
export function computeDocumentedWebhookDigestHex({ appId, data, timeStamp, oaSecretKey }) {
  for (const [name, value] of Object.entries({ appId, data, timeStamp, oaSecretKey })) {
    if (typeof value !== 'string') throw new TypeError(`${name} must be a string`);
  }

  return createHash('sha256')
    .update(`${appId}${data}${timeStamp}${oaSecretKey}`, 'utf8')
    .digest('hex');
}

/** Compare a supplied hex digest with the published formula in constant time. */
export function verifyDocumentedWebhookDigestHex(input, providedDigestHex) {
  if (typeof providedDigestHex !== 'string' || !/^[\da-f]{64}$/i.test(providedDigestHex)) return false;

  const expected = Buffer.from(computeDocumentedWebhookDigestHex(input), 'hex');
  const provided = Buffer.from(providedDigestHex, 'hex');
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

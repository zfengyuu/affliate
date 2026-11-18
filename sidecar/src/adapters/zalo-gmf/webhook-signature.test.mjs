import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeDocumentedWebhookDigestHex,
  verifyDocumentedWebhookDigestHex,
} from './webhook-signature.mjs';

const mockWebhook = {
  appId: 'synthetic-app-01',
  data: '{"event_name":"user_send_group_text","timestamp":"1700000000000"}',
  timeStamp: '1700000000000',
  oaSecretKey: 'synthetic-oa-secret-only-for-test',
};
const expectedDigest = '9229f31bce1bed680f2d795edf004d7e987e1ef2c5c5267e972b5d43da9a6360';

test('computes the documented GMF webhook SHA-256 formula for synthetic data', () => {
  assert.equal(computeDocumentedWebhookDigestHex(mockWebhook), expectedDigest);
  assert.equal(verifyDocumentedWebhookDigestHex(mockWebhook, expectedDigest), true);
});

test('rejects a changed payload or malformed digest', () => {
  assert.equal(
    verifyDocumentedWebhookDigestHex({ ...mockWebhook, data: `${mockWebhook.data} ` }, expectedDigest),
    false
  );
  assert.equal(verifyDocumentedWebhookDigestHex(mockWebhook, 'not-a-digest'), false);
});

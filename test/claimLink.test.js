import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_CLAIM_BASE_URL,
  claimBaseUrl,
  claimPayload,
  claimSignature,
  claimToken,
  claimUrl,
  normalizeSpinCode,
  validClaimToken
} from '../src/claimLink.js'
import {
  CLAIM_LINK_TEST_CODE,
  CLAIM_LINK_TEST_SECRET,
  CLAIM_LINK_TEST_VECTOR
} from './claimLink.fixture.js'

test('claim token matches the shared fixture vector', () => {
  const { secret, code, compact, payload, sig, token } = CLAIM_LINK_TEST_VECTOR
  assert.equal(normalizeSpinCode(code), compact)
  assert.equal(normalizeSpinCode('abcd2345'), compact)
  assert.equal(claimPayload(code), payload)
  assert.equal(claimPayload(compact), payload)
  assert.equal(claimSignature(payload, secret), sig)
  assert.equal(claimToken(code, secret), token)
  assert.equal(claimToken(compact, secret), token)
  assert.equal(validClaimToken(token, secret), true)
  assert.equal(validClaimToken(token, 'wrong-secret'), false)
  assert.equal(Buffer.from(sig, 'base64url').length, 32)
})

test('claim URL uses CLAIM_BASE_URL and defaults to the history portal', () => {
  assert.equal(claimBaseUrl({}), DEFAULT_CLAIM_BASE_URL)
  assert.equal(claimUrl(CLAIM_LINK_TEST_CODE, {}), '')
  assert.equal(
    claimUrl(CLAIM_LINK_TEST_CODE, { CLAIM_LINK_SECRET: CLAIM_LINK_TEST_SECRET }),
    CLAIM_LINK_TEST_VECTOR.url
  )
  assert.equal(
    claimUrl(CLAIM_LINK_TEST_CODE, {
      CLAIM_LINK_SECRET: CLAIM_LINK_TEST_SECRET,
      CLAIM_BASE_URL: 'https://history.example.test/'
    }),
    `https://history.example.test/claim/${CLAIM_LINK_TEST_VECTOR.token}`
  )
})

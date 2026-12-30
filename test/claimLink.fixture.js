/** Shared fixture so the history claim portal can verify the same token. */
export const CLAIM_LINK_TEST_SECRET = 'test-claim-link-secret'
export const CLAIM_LINK_TEST_CODE = 'ABCD 2345'
export const CLAIM_LINK_TEST_VECTOR = {
  secret: CLAIM_LINK_TEST_SECRET,
  code: CLAIM_LINK_TEST_CODE,
  compact: 'ABCD2345',
  payload: 'QUJDRDIzNDU',
  sig: 'by4bEBPtwPkiKGKbf_UqZjv_6v8crUeEvjcsf_HK4p8',
  token: 'QUJDRDIzNDU.by4bEBPtwPkiKGKbf_UqZjv_6v8crUeEvjcsf_HK4p8',
  url: 'https://history.renofiesta.sg/claim/QUJDRDIzNDU.by4bEBPtwPkiKGKbf_UqZjv_6v8crUeEvjcsf_HK4p8'
}

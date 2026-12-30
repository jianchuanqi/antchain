import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canRevokeLabel, matchesLabelFilter, verificationText } from '../src/verification.js'

test('only matching active labels with all local checks can pass', () => {
  const verification = { inputCommitment: true, algorithmCommitment: true, resultCommitment: true, evidenceHashConsistent: true, ledgerConfirmed: false }
  const data = { labelId: 'sample', status: 'ACTIVE', ledger: { status: 'CONFIRMED' }, verification }
  const show = change => verificationText({ success: true, data: { ...data, ...change } }, 'sample')
  assert.match(show({}), /校验通过，未确认链上存证/)
  for (const change of [{ status: 'REVOKED' }, { status: 'EXPIRED' }, { labelId: 'other' }, { ledger: { status: 'FAILED' } }, { verification: {} }, { verification: { ...verification, resultCommitment: false } }]) {
    assert.doesNotMatch(show(change), /校验通过/)
  }
})

test('revocation is available after issuance and disabled while awaiting confirmation', () => {
  assert.equal(canRevokeLabel({ status: 'ACTIVE', ledger: { status: 'CONFIRMED' } }), true)
  assert.equal(canRevokeLabel({ status: 'PENDING_CHAIN', ledger: { status: 'PENDING' } }), false)
  for (const status of ['PENDING', 'CHAIN_FAILED', 'PENDING_REVOCATION', 'REVOKED']) {
    assert.equal(canRevokeLabel({ status }), false, status)
  }
})

test('a failed revocation can still be retried for a legacy label', () => {
  assert.equal(canRevokeLabel({ status: 'PENDING_CHAIN', ledger: { status: 'FAILED' } }), true)
  assert.equal(canRevokeLabel({ status: 'CHAIN_FAILED', ledger: { status: 'FAILED' } }), false)
})

test('pending filter includes both pending actions and preserves the original categories', () => {
  const statuses = ['ACTIVE', 'PENDING', 'PENDING_CHAIN', 'PENDING_REVOCATION', 'CHAIN_FAILED', 'REVOKED', undefined]
  const shown = filter => statuses.filter(status => matchesLabelFilter(status, filter))
  assert.deepEqual(shown('全部'), statuses)
  assert.deepEqual(shown('PENDING'), ['PENDING', 'PENDING_CHAIN', 'PENDING_REVOCATION', undefined])
  assert.deepEqual(shown('REVOKED'), ['REVOKED'])
})

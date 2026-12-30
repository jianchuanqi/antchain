export function verificationText(body, id) {
  const data = body?.data
  if (body?.success !== true || data?.labelId !== id) return '未取得对应标识的查验结果'
  const checks = data.verification
  const ledger = data.ledger?.status
  const summary = `标识状态 ${data.status || '未知'}，存证状态 ${ledger || '未知'}`
  if (data.status !== 'ACTIVE' || ledger !== 'CONFIRMED') return summary
  const valid = ['inputCommitment', 'algorithmCommitment', 'resultCommitment', 'evidenceHashConsistent']
    .every(key => checks?.[key] === true)
  if (!valid) return `${summary}，本地完整性校验未通过`
  return `本地完整性校验通过，${checks.ledgerConfirmed === true ? '链上已确认' : '未确认链上存证'}`
}

export function canRevokeLabel(label) {
  // Failed issuance is CHAIN_FAILED. A failed anchor on PENDING_CHAIN is a legacy revocation retry.
  if (label?.status === 'PENDING_CHAIN') return label.ledger?.status === 'FAILED'
  return ['ACTIVE', 'SUSPENDED', 'EXPIRED'].includes(label?.status)
}

export function matchesLabelFilter(status, filter) {
  if (filter === 'PENDING') return !status || ['PENDING', 'PENDING_CHAIN', 'PENDING_REVOCATION'].includes(status)
  return filter === '全部' || status === filter
}

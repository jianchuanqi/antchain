/**
 * Check the calendar day before applying the zone offset. Date.parse alone
 * rolls February 30 into March and can extract a year from unrelated text.
 * Preserve ISO dates, times with optional fractions, and UTC/numeric offsets.
 */
export function labelTime(value: unknown): number {
  if (typeof value !== "string") return NaN;
  const text = value.trim();
  const match =
    /^(\d{4}-\d{2}-\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i
      .exec(text);
  if (!match) return NaN;
  const day = new Date(match[1] + "T00:00:00Z");
  if (
    !Number.isFinite(day.getTime()) ||
    day.toISOString().slice(0, 10) !== match[1]
  ) {
    return NaN;
  }
  // Use the ISO parser for space-separated times too. The fallback parser
  // can accept impossible offsets such as +24:00 or +0199.
  return Date.parse(text.replace(" ", "T"));
}

export function validReceiptTime(
  value: unknown,
  notBeforeMs = -Infinity,
): boolean {
  const instant = labelTime(value);
  return instant >= notBeforeMs && instant <= Date.now();
}

/** Only a confirmed issuance can be assessed for expiry. */
export function issuanceStatus(
  requestedAt: unknown,
  issuedAt: unknown,
  expiresAt: unknown,
  nowMs: number,
): "ACTIVE" | "EXPIRED" | "PENDING_CHAIN" {
  const issued = labelTime(issuedAt);
  const requested = labelTime(requestedAt);
  if (!(requested <= issued && issued <= nowMs)) return "PENDING_CHAIN";
  if (expiresAt === undefined) return "ACTIVE";
  const expiry = labelTime(expiresAt);
  if (!Number.isFinite(expiry) || expiry <= issued) return "PENDING_CHAIN";
  return expiry <= nowMs ? "EXPIRED" : "ACTIVE";
}

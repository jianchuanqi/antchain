/** Stable serialisation prevents key insertion order from changing commitments. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) throw new TypeError("Expected a JSON value");
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${
      Array.from(value, (item) => canonicalJson(item ?? null)).join(",")
    }]`;
  }
  const record = value as Record<string, unknown>;
  return `{${
    Object.keys(record).filter((key) => record[key] !== undefined).sort().map((
      key,
    ) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")
  }}`;
}

export async function sha256(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

export function rounded(value: number): number {
  // Scores are reproducible across JS runtimes and safe to use in a commitment.
  return Number(value.toFixed(6));
}

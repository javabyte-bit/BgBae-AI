const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** UTC calendar day as `YYYY-MM-DD`, used for the daily free/guest allowances. */
export function todayUtcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Parses a compact duration such as `15m`, `24h` or `30d` into milliseconds.
 * Throws on anything else so a typo fails fast at boot instead of at runtime.
 */
export function parseDurationMs(input: string): number {
  const match = /^(\d+)\s*(s|m|h|d)$/.exec(input.trim());
  const [, rawAmount, rawUnit] = match ?? [];

  if (!rawAmount || !rawUnit) {
    throw new Error(`Invalid duration "${input}". Expected a value like 15m, 24h or 30d.`);
  }

  return Number(rawAmount) * UNIT_MS[rawUnit as keyof typeof UNIT_MS];
}

export function addMilliseconds(date: Date, milliseconds: number): Date {
  return new Date(date.getTime() + milliseconds);
}

export function expiryFromNow(duration: string, now: Date = new Date()): Date {
  return addMilliseconds(now, parseDurationMs(duration));
}

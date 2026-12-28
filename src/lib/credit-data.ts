export type CreditUsageEntry = {
  filename: string;
  status: "processing" | "succeeded" | "failed";
  source: "daily_free" | "credits" | "guest" | null;
  createdAt: string | null;
};

type CreditSnapshotBase = {
  freeDailyLimit: number;
  guestDailyLimit: number;
  signupBonusCredits: number;
  successfulImageAccountCreditCost: number;
  failedImageCreditCost: number;
  resetTimeZone: "UTC";
  nextResetAt: string;
  availableCredits: number;
  totalAccountCreditsUsed: number;
  totalImageCreditsUsed: number;
  recentUsage: CreditUsageEntry[];
};

export type CreditSnapshot = CreditSnapshotBase & (
  | { accountType: "member"; dailyFreeUsed: number; dailyFreeRemaining: number }
  | { accountType: "guest"; guestDailyUsed: number; guestDailyRemaining: number }
);

export class CreditSummaryResponseError extends Error {
  constructor(
    readonly path: string,
    readonly expected: string,
    readonly actualType: string,
    readonly reason: string,
  ) {
    super(`Credit summary contract mismatch at ${path}: expected ${expected}, received ${actualType} (${reason}).`);
    this.name = "CreditSummaryResponseError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function valueType(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (value instanceof Date) return "date object";
  return typeof value;
}

function invalid(path: string, expected: string, value: unknown, reason: string): never {
  throw new CreditSummaryResponseError(path, expected, valueType(value), reason);
}

function isIsoUtcTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

/** Validates the wire response before UI code treats it as a live balance. */
export function parseCreditSnapshot(value: unknown): CreditSnapshot {
  if (!isRecord(value)) invalid("$", "JSON object", value, "top-level response must be an object");
  if (value["ok"] !== true) invalid("$.ok", "boolean true", value["ok"], "response is not successful");

  const accountType = value["accountType"];
  if (accountType !== "member" && accountType !== "guest") {
    invalid("$.accountType", '"member" or "guest"', accountType, "unknown account variant");
  }

  const numericFields = [
    "freeDailyLimit",
    "guestDailyLimit",
    "signupBonusCredits",
    "successfulImageAccountCreditCost",
    "failedImageCreditCost",
    "availableCredits",
    "totalAccountCreditsUsed",
    "totalImageCreditsUsed",
    ...(accountType === "member"
      ? ["dailyFreeUsed", "dailyFreeRemaining"]
      : ["guestDailyUsed", "guestDailyRemaining"]),
  ];
  for (const field of numericFields) {
    if (!nonNegativeNumber(value[field])) {
      invalid(`$.${field}`, "non-negative finite number", value[field], "balance or limit field has the wrong type or value");
    }
  }

  if (value["resetTimeZone"] !== "UTC") {
    invalid("$.resetTimeZone", '"UTC"', value["resetTimeZone"], "backend reset timezone must be explicit");
  }
  if (typeof value["nextResetAt"] !== "string" || !isIsoUtcTimestamp(value["nextResetAt"])) {
    invalid("$.nextResetAt", "ISO 8601 UTC timestamp string", value["nextResetAt"], "reset timestamp is missing or invalid");
  }
  if (!Array.isArray(value["recentUsage"])) {
    invalid("$.recentUsage", "array", value["recentUsage"], "usage history must be an array");
  }

  const recentUsage = value["recentUsage"].map((entry, index): CreditUsageEntry => {
    const path = `$.recentUsage[${index}]`;
    if (!isRecord(entry)) invalid(path, "object", entry, "usage entry must be an object");
    if (typeof entry["filename"] !== "string") {
      invalid(`${path}.filename`, "string", entry["filename"], "usage filename is required");
    }
    if (entry["status"] !== "processing" && entry["status"] !== "succeeded" && entry["status"] !== "failed") {
      invalid(`${path}.status`, '"processing", "succeeded", or "failed"', entry["status"], "unknown job status");
    }
    if (
      entry["source"] != null &&
      entry["source"] !== "daily_free" &&
      entry["source"] !== "credits" &&
      entry["source"] !== "guest"
    ) {
      invalid(`${path}.source`, "known credit source or null", entry["source"], "unknown or malformed credit source");
    }
    if (
      entry["createdAt"] != null &&
      (typeof entry["createdAt"] !== "string" || !isIsoUtcTimestamp(entry["createdAt"]))
    ) {
      invalid(`${path}.createdAt`, "ISO 8601 UTC timestamp string or null", entry["createdAt"], "history timestamp is malformed");
    }

    return {
      filename: entry["filename"],
      status: entry["status"],
      source: entry["source"] == null ? null : entry["source"],
      createdAt: entry["createdAt"] == null ? null : entry["createdAt"],
    };
  });

  const common: CreditSnapshotBase = {
    freeDailyLimit: value["freeDailyLimit"] as number,
    guestDailyLimit: value["guestDailyLimit"] as number,
    signupBonusCredits: value["signupBonusCredits"] as number,
    successfulImageAccountCreditCost: value["successfulImageAccountCreditCost"] as number,
    failedImageCreditCost: value["failedImageCreditCost"] as number,
    resetTimeZone: "UTC",
    nextResetAt: value["nextResetAt"] as string,
    availableCredits: value["availableCredits"] as number,
    totalAccountCreditsUsed: value["totalAccountCreditsUsed"] as number,
    totalImageCreditsUsed: value["totalImageCreditsUsed"] as number,
    recentUsage,
  };

  return accountType === "member"
    ? {
        ...common,
        accountType,
        dailyFreeUsed: value["dailyFreeUsed"] as number,
        dailyFreeRemaining: value["dailyFreeRemaining"] as number,
      }
    : {
        ...common,
        accountType,
        guestDailyUsed: value["guestDailyUsed"] as number,
        guestDailyRemaining: value["guestDailyRemaining"] as number,
      };
}

export function formatCreditReset(value: string, locale?: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "the next UTC midnight";
  return `${new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date)} UTC`;
}

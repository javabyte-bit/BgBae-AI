import { useCallback, useRef, useState } from "react";

import { apiErrorFromResponse, apiFetch } from "@/lib/api-client";
import { CreditSummaryResponseError, parseCreditSnapshot, type CreditSnapshot } from "@/lib/credit-data";

export type CreditSummaryState =
  | { status: "loading"; credits: CreditSnapshot | null; error: null }
  | { status: "ready"; credits: CreditSnapshot; error: null }
  | { status: "error"; credits: null; error: string };

export type CreditSummaryLoader = () => Promise<unknown>;

export async function requestCreditSummary(fetcher: typeof apiFetch = apiFetch): Promise<unknown> {
  const response = await fetcher("/api/credits/summary", { headers: { Accept: "application/json" } });
  if (!response.ok) throw await apiErrorFromResponse(response);

  const contentType = response.headers.get("content-type") ?? "missing content-type";
  if (!/(?:application\/json|application\/[a-z0-9.+-]+\+json)/i.test(contentType)) {
    throw new CreditSummaryResponseError("$", "JSON response", contentType, "successful response has a non-JSON content type");
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new CreditSummaryResponseError("$", "valid JSON object", "invalid JSON body", "response body could not be parsed");
  }
  return payload;
}

async function loadCreditSummary(): Promise<unknown> {
  return requestCreditSummary();
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.name === "CreditSummaryResponseError") return error.message;
  if (error instanceof TypeError) {
    return "Could not reach the credit service. Check your connection and try again.";
  }
  if (error instanceof Error && error.message) return error.message;
  return "Could not reach the credit service. Check your connection and try again.";
}

export function useCreditSummary(loader: CreditSummaryLoader = loadCreditSummary) {
  const requestNumber = useRef(0);
  const [state, setState] = useState<CreditSummaryState>({
    status: "loading",
    credits: null,
    error: null,
  });

  const refreshCredits = useCallback(async () => {
    const request = ++requestNumber.current;
    setState({ status: "loading", credits: null, error: null });
    try {
      const credits = parseCreditSnapshot(await loader());
      if (request === requestNumber.current) setState({ status: "ready", credits, error: null });
    } catch (error) {
      if (error instanceof CreditSummaryResponseError) {
        // Diagnostics contain only response shape metadata, never payload values, cookies, or identity.
        console.warn("Credit summary response validation failed", {
          path: error.path,
          expected: error.expected,
          actualType: error.actualType,
          reason: error.reason,
        });
      }
      if (request === requestNumber.current) {
        setState({ status: "error", credits: null, error: errorMessage(error) });
      }
    }
  }, [loader]);

  return { ...state, refreshCredits };
}

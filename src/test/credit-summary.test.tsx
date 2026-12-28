import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { HowCreditsWorkSection } from "@/components/bgbae/HowCreditsWorkSection";
import { ApiError } from "@/lib/api-client";
import { CreditSummaryResponseError, parseCreditSnapshot } from "@/lib/credit-data";
import { requestCreditSummary, useCreditSummary } from "@/lib/use-credit-summary";

function snapshot(accountType: "member" | "guest"): unknown {
  return {
    ok: true,
    accountType,
    freeDailyLimit: 3,
    guestDailyLimit: 2,
    signupBonusCredits: 0,
    successfulImageAccountCreditCost: 1,
    failedImageCreditCost: 0,
    resetTimeZone: "UTC",
    nextResetAt: "2030-01-02T00:00:00.000Z",
    ...(accountType === "member"
      ? { dailyFreeUsed: 1, dailyFreeRemaining: 2 }
      : { guestDailyUsed: 1, guestDailyRemaining: 1 }),
    availableCredits: 0,
    totalAccountCreditsUsed: 0,
    totalImageCreditsUsed: 1,
    recentUsage: accountType === "member"
      ? [{ filename: "photo.png", status: "succeeded", source: "daily_free", createdAt: "2030-01-01T12:00:00.000Z" }]
      : [],
  };
}

describe("credit summary response and loading state", () => {
  it("parses authenticated credit summaries", () => {
    expect(parseCreditSnapshot(snapshot("member"))).toMatchObject({
      accountType: "member",
      dailyFreeRemaining: 2,
      availableCredits: 0,
    });
  });

  it("parses guest credit summaries", () => {
    expect(parseCreditSnapshot(snapshot("guest"))).toMatchObject({
      accountType: "guest",
      guestDailyRemaining: 1,
      availableCredits: 0,
    });
  });

  it("rejects malformed API responses instead of treating them as balances", () => {
    try {
      parseCreditSnapshot({ ok: true, accountType: "member" });
      throw new Error("Expected the parser to reject malformed data");
    } catch (error) {
      expect(error).toBeInstanceOf(CreditSummaryResponseError);
      expect(error).toMatchObject({
        path: "$.freeDailyLimit",
        expected: "non-negative finite number",
        actualType: "undefined",
      });
    }
  });

  it("reports the actual content type when a successful request returns HTML", async () => {
    const fetcher = vi.fn(async () => new Response("<html>not JSON</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    }));

    await expect(requestCreditSummary(fetcher)).rejects.toMatchObject({
      name: "CreditSummaryResponseError",
      path: "$",
      expected: "JSON response",
      actualType: "text/html",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "/api/credits/summary",
      expect.objectContaining({ headers: { Accept: "application/json" } }),
    );
  });

  it("parses the production request body exactly once through the hook", async () => {
    const body = snapshot("member");
    const fetcher = vi.fn(async () => new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    }));
    const loader = () => requestCreditSummary(fetcher);
    const { result } = renderHook(() => useCreditSummary(loader));

    await act(async () => { await result.current.refreshCredits(); });

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("ready");
    expect(result.current.credits?.accountType).toBe("member");
    expect(result.current.credits?.availableCredits).toBe(0);
  });

  it("preserves useful HTTP API errors", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      ok: false,
      code: "INTERNAL_ERROR",
      error: "Credit summary unavailable.",
    }), { status: 503, headers: { "content-type": "application/json" } }));

    await expect(requestCreditSummary(fetcher)).rejects.toMatchObject({
      status: 503,
      message: "Credit summary unavailable.",
    });
  });

  it("accepts null or omitted optional usage metadata from older processing records", () => {
    const legacy = snapshot("member") as Record<string, unknown>;
    legacy["recentUsage"] = [{ filename: "photo.png", status: "succeeded", source: null, createdAt: null }];

    expect(parseCreditSnapshot(legacy).recentUsage[0]).toEqual({
      filename: "photo.png",
      status: "succeeded",
      source: null,
      createdAt: null,
    });

    (legacy["recentUsage"] as Array<Record<string, unknown>>)[0] = {
      filename: "photo.png",
      status: "succeeded",
    };
    expect(parseCreditSnapshot(legacy).recentUsage[0]).toMatchObject({
      source: null,
      createdAt: null,
    });
  });

  it("resolves loading to authenticated data when the request completes", async () => {
    let resolveRequest!: (value: unknown) => void;
    const loader = vi.fn(() => new Promise<unknown>((resolve) => { resolveRequest = resolve; }));
    const { result } = renderHook(() => useCreditSummary(loader));

    expect(result.current.status).toBe("loading");
    let request!: Promise<void>;
    act(() => { request = result.current.refreshCredits(); });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    await act(async () => {
      resolveRequest(snapshot("member"));
      await request;
    });

    expect(result.current.status).toBe("ready");
    expect(result.current.credits?.availableCredits).toBe(0);
  });

  it("prevents an older response from overwriting a newer credit refresh", async () => {
    let resolveOlder!: (value: unknown) => void;
    let resolveNewer!: (value: unknown) => void;
    const older = new Promise<unknown>((resolve) => { resolveOlder = resolve; });
    const newerSnapshot = { ...(snapshot("member") as Record<string, unknown>), availableCredits: 4 };
    const newer = new Promise<unknown>((resolve) => { resolveNewer = resolve; });
    const loader = vi.fn().mockReturnValueOnce(older).mockReturnValueOnce(newer);
    const { result } = renderHook(() => useCreditSummary(loader));

    let olderRequest!: Promise<void>;
    let newerRequest!: Promise<void>;
    act(() => { olderRequest = result.current.refreshCredits(); });
    act(() => { newerRequest = result.current.refreshCredits(); });
    await act(async () => {
      resolveNewer(newerSnapshot);
      await newerRequest;
    });
    expect(result.current.status).toBe("ready");
    expect(result.current.credits?.availableCredits).toBe(4);

    await act(async () => {
      resolveOlder(snapshot("member"));
      await olderRequest;
    });
    expect(result.current.status).toBe("ready");
    expect(result.current.credits?.availableCredits).toBe(4);
  });

  it("shows a useful error for unauthorized responses and retries successfully", async () => {
    const loader = vi.fn()
      .mockRejectedValueOnce(new ApiError(401, "UNAUTHENTICATED", "Session expired. Sign in again."))
      .mockResolvedValueOnce(snapshot("member"));
    const { result } = renderHook(() => useCreditSummary(loader));

    await act(async () => { await result.current.refreshCredits(); });
    expect(result.current.status).toBe("error");
    if (result.current.status === "error") expect(result.current.error).toBe("Session expired. Sign in again.");

    await act(async () => { await result.current.refreshCredits(); });
    expect(result.current.status).toBe("ready");
    expect(result.current.credits?.accountType).toBe("member");
  });

  it("shows malformed-response errors and can recover on retry", async () => {
    const loader = vi.fn()
      .mockResolvedValueOnce({ ok: true, accountType: "guest" })
      .mockResolvedValueOnce(snapshot("guest"));
    const { result } = renderHook(() => useCreditSummary(loader));

    await act(async () => { await result.current.refreshCredits(); });
    expect(result.current.status).toBe("error");
    if (result.current.status === "error") {
      expect(result.current.error).toContain("$.freeDailyLimit");
      expect(result.current.error).toContain("received undefined");
    }

    await act(async () => { await result.current.refreshCredits(); });
    expect(result.current.status).toBe("ready");
    if (result.current.credits?.accountType === "guest") {
      expect(result.current.credits.guestDailyRemaining).toBe(1);
    } else {
      throw new Error("Expected guest credit summary");
    }
  });

  it("replaces the loading message with a retryable UI error", () => {
    const onRetry = vi.fn();
    const view = render(
      <HowCreditsWorkSection credits={null} status="loading" error={null} onRetry={onRetry} />,
    );
    expect(screen.getByText(/credit limits are loading/i)).toBeInTheDocument();

    view.rerender(
      <HowCreditsWorkSection credits={null} status="error" error="API is unavailable." onRetry={onRetry} />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("API is unavailable.");
    fireEvent.click(screen.getByRole("button", { name: "Retry credit request" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    view.rerender(
      <HowCreditsWorkSection
        credits={parseCreditSnapshot(snapshot("member"))}
        status="ready"
        error={null}
        onRetry={onRetry}
      />,
    );
    expect(screen.queryByText(/credit limits are loading/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/new account bonus/i)).not.toBeInTheDocument();
  });
});

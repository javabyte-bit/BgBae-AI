
export type AuthenticatedRequest = {
  userId: string;
  claims: Record<string, unknown>;
  accessToken: string;
};

// Native Supabase authentication is verified by auth.middleware.ts
// using the Bearer token supplied by the browser.
export async function authenticateRequest(
  _request: Request,
): Promise<AuthenticatedRequest | null> {
  return null;
}

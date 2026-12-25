
import { createMiddleware } from "@tanstack/react-start";
import { getAuth } from "./auth-factory";

export const attachSupabaseAuth = createMiddleware({ type: "function" }).client(
  async ({ next }) => {
    const auth = await getAuth();
    const { data } = await auth.getSession();
    const token = data.session?.access_token;

    return next({
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  },
);

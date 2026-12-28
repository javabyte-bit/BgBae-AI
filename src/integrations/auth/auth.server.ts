// Created by the Lovable Auth integration. Edit to tune SDK options; it is
// only re-created when deleted.
import { createAuthServer, type AuthServer } from "@lovable.dev/lovable-auth-js/server";

import { AUTH_SETUP } from "@/integrations/auth/setup";

let instance: AuthServer | null = null;

export function getAuth(): AuthServer {
  if (!instance) {
    instance = createAuthServer({
      setup: AUTH_SETUP,
      trustRequestOrigin: true,
      errorURL: "/login",
      hooks: {
        session: {
          create: {
            // Runs on every sign-in: creates the member's profile while preserving existing credit balances.
            before: async ({ user }) => {
              try {
                const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
                const { error } = await supabaseAdmin.rpc("ensure_user", {
                  _user_id: user.id,
                  _email: user.email ?? "",
                  _name: user.name ?? "",
                  _avatar: user.image ?? "",
                });
                if (error) console.error("Could not prepare the member account", error);
              } catch (error) {
                console.error("Could not prepare the member account", error);
              }
            },
          },
        },
      },
    });
  }
  return instance;
}

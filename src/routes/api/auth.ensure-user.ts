
import { createFileRoute } from "@tanstack/react-router";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export const Route = createFileRoute("/api/auth/ensure-user")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        try {
          const authorization = request.headers.get("authorization");

          if (!authorization?.startsWith("Bearer ")) {
            return Response.json(
              { ok: false, error: "Authentication required." },
              { status: 401 },
            );
          }

          const token = authorization.slice(7).trim();

          if (!token || token.split(".").length !== 3) {
            return Response.json(
              { ok: false, error: "Invalid access token." },
              { status: 401 },
            );
          }

          const url = process.env["SUPABASE_URL"];
          const key = process.env["SUPABASE_PUBLISHABLE_KEY"];

          if (!url || !key) {
            throw new Error("Supabase server configuration is missing.");
          }

          const supabase = createClient(url, key, {
            global: {
              headers: {
                Authorization: `Bearer ${token}`,
              },
            },
            auth: {
              persistSession: false,
              autoRefreshToken: false,
            },
          });

          const { data, error } = await supabase.auth.getClaims(token);

          if (error || !data?.claims?.sub) {
            return Response.json(
              { ok: false, error: "Invalid or expired session." },
              { status: 401 },
            );
          }

          const userId = data.claims.sub;
          const email =
            typeof data.claims.email === "string"
              ? data.claims.email
              : null;

          const name =
            typeof data.claims.user_metadata === "object" &&
            data.claims.user_metadata !== null &&
            "full_name" in data.claims.user_metadata &&
            typeof data.claims.user_metadata.full_name === "string"
              ? data.claims.user_metadata.full_name
              : null;

          const avatar =
            typeof data.claims.user_metadata === "object" &&
            data.claims.user_metadata !== null &&
            "avatar_url" in data.claims.user_metadata &&
            typeof data.claims.user_metadata.avatar_url === "string"
              ? data.claims.user_metadata.avatar_url
              : null;

          const { error: ensureError } = await supabaseAdmin.rpc(
            "ensure_user",
            {
              _user_id: userId,
              _email: email,
              _name: name,
              _avatar: avatar,
            },
          );

          if (ensureError) {
            console.error("[ensure-user] Profile initialization failed:", ensureError);
            return Response.json(
              { ok: false, error: "Could not initialize your account." },
              { status: 500 },
            );
          }

          return Response.json({ ok: true });
        } catch (error) {
          console.error("[ensure-user] Request failed:", error);

          return Response.json(
            { ok: false, error: "Account initialization failed." },
            { status: 500 },
          );
        }
      },
    },
  },
});

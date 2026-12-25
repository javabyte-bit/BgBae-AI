import type { AuthenticatedUser } from "../middleware/auth.js";

declare global {
  namespace Express {
    interface Request {
      /** Set by optionalAuth / requireAuth. */
      user?: AuthenticatedUser;
    }
  }
}

export {};

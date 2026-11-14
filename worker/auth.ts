import { accessIdentity, emailAllowed } from "cloudflare-foundation";
import type { Env, Identity } from "./types";

// Cloudflare Access identity verification, through the shared foundation.
//
// In production, Access gates the whole zone at the edge and injects the
// `Cf-Access-Jwt-Assertion` header. The foundation independently verifies that
// token against the team's published keys, its issuer and this app's audience
// (defense in depth — never trust "Access is in front of me" alone), and reads
// the CF_Authorization cookie when the header is missing, as before.
// In local dev, Access can't gate localhost, so DEV_AUTH_BYPASS short-circuits.

export async function verifyAccess(request: Request, env: Env, ctx?: ExecutionContext): Promise<Identity | null> {
  if (env.DEV_AUTH_BYPASS === "true") {
    return { email: env.DEV_USER_EMAIL || "dev@localhost" };
  }
  const identity = await accessIdentity(request, ctx, {
    teamDomain: env.CF_ACCESS_TEAM_DOMAIN,
    audience: env.CF_ACCESS_AUD,
  });
  return identity ? { email: identity.email } : null;
}

/** True if the identity is allowed to perform writes (git commits). Case and spaces are ignored, as before. */
export function isEditor(identity: Identity, env: Env): boolean {
  return emailAllowed(identity.email, env.ALLOWED_EDITORS || "");
}

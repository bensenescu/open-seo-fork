import { env } from "cloudflare:workers";
import {
  EVERYAPP_IDENTITY_HEADER,
  verifyGatewayIdentity,
} from "@/lib/everyapp-identity";
import { ensureEveryAppOrganizationForUser } from "@/server/auth/everyapp-organization";
import { AppError } from "@/server/lib/errors";
import { ensureUserRecord } from "./delegated";
import type { EnsuredUserContext } from "./types";

export async function resolveEveryAppGatewayContext(
  headers: Headers,
): Promise<EnsuredUserContext> {
  const missing = [
    env.EVERYAPP_IDENTITY_PUBLIC_KEYS?.trim()
      ? null
      : "EVERYAPP_IDENTITY_PUBLIC_KEYS",
    env.EVERYAPP_IDENTITY_ISSUER?.trim() ? null : "EVERYAPP_IDENTITY_ISSUER",
    env.EVERYAPP_APP_ID?.trim() ? null : "EVERYAPP_APP_ID",
  ]
    .filter(Boolean)
    .join(" and ");

  if (missing) {
    throw new AppError(
      "AUTH_CONFIG_MISSING",
      `Missing every-app gateway configuration: set ${missing} on the deployment. The deploy sets them from the gateway's identity keys — see docs/SELF_HOSTING_EVERY_APP.md.`,
    );
  }

  if (!headers.get(EVERYAPP_IDENTITY_HEADER)) {
    // The gateway injects this header on every proxied request, so its absence
    // means the Worker is being reached directly, which is a setup problem
    // rather than a signed-out user.
    throw new AppError(
      "AUTH_CONFIG_MISSING",
      "No every-app identity token on the request. This worker must be reached through the every-app gateway — it is deployed without a route or workers.dev hostname, and the gateway's service binding is the only supported ingress.",
    );
  }

  // The verifier is fail-closed and logs the underlying jose failure itself;
  // every rejection collapses to a bare 401 here (re-authenticating at the
  // gateway mints a fresh token, which is the only fix a user has).
  const identity = await verifyGatewayIdentity(headers, env);

  if (!identity) {
    throw new AppError("UNAUTHENTICATED");
  }

  const userEmail = await ensureUserRecord(identity.sub, identity.email);
  const organizationId = await ensureEveryAppOrganizationForUser({
    userId: identity.sub,
    orgId: identity.orgId,
    orgRole: identity.orgRole,
  });

  return {
    userId: identity.sub,
    userEmail,
    // The gateway is the identity authority; there is no unverified state.
    emailVerified: true,
    organizationId,
  };
}

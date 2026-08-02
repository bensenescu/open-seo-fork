import { decodeProtectedHeader, importSPKI, jwtVerify } from "jose";

// every-app gateway identity verification (AUTH_MODE=everyapp_gateway).
//
// The Worker is private (no route, no workers.dev hostname): the gateway's
// service binding is the only ingress. It terminates the user session at the
// perimeter, strips inbound cookie/authorization/x-everyapp-* headers, and
// injects a short-lived signed identity JWT on every proxied request.
//
// A bare header is never a trust source, so verification is fail-closed: the
// algorithm and key id are pinned BEFORE any signature work (defeats
// `alg: none` and algorithm confusion), the audience must equal this app's
// gateway id, and the key set is static config (current + next public key, so
// rotation is a var update), never a runtime JWKS fetch.

export const EVERYAPP_IDENTITY_HEADER = "x-everyapp-identity";

const IDENTITY_ALG = "RS256";
const IDENTITY_KEY_ID = "everyapp-identity";
const IDENTITY_DEV_KEY_ID = "everyapp-identity-dev";

export type GatewayIdentityEnv = {
  EVERYAPP_IDENTITY_PUBLIC_KEYS?: string;
  EVERYAPP_IDENTITY_ISSUER?: string;
  EVERYAPP_APP_ID?: string;
  EVERYAPP_DEV?: string;
};

type GatewayIdentity = {
  sub: string;
  email: string;
  orgId: string;
  orgRole: string;
};

// The gateway delivers its verification keys as a JSON array of SPKI PEM
// strings (current + next); a single bare PEM is accepted too. `\n`-escaped
// newlines are unescaped, matching how deploy tooling embeds PEMs in Worker
// vars.
function unescapeNewlines(key: string) {
  return key.replace(/\\n/g, "\n");
}

export function parseIdentityPublicKeys(raw: string | undefined): string[] {
  if (!raw || raw.trim().length === 0) return [];

  if (!raw.trim().startsWith("[")) return [unescapeNewlines(raw)];

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every((key) => typeof key === "string" && key.length > 0)
    ) {
      return parsed.map(unescapeNewlines);
    }
  } catch {
    // fall through to empty (fail closed)
  }

  return [];
}

// SPKI imports are async, so import lazily on first use and memoize per PEM for
// the isolate's lifetime.
const importedKeys = new Map<string, ReturnType<typeof importSPKI>>();

function keyFor(pem: string) {
  const cached = importedKeys.get(pem);
  if (cached) return cached;

  const imported = importSPKI(pem, IDENTITY_ALG);
  importedKeys.set(pem, imported);

  return imported;
}

function requiredClaim(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

// Resolves the request's verified gateway identity, or null when the identity
// JWT is missing or invalid in any way (fail closed). Unknown claims (`scopes`,
// `chan`, `act`, `jti`) are tolerated — the gateway adds them over time.
export async function verifyGatewayIdentity(
  headers: Headers,
  env: GatewayIdentityEnv,
): Promise<GatewayIdentity | null> {
  const token = headers.get(EVERYAPP_IDENTITY_HEADER);
  if (!token) return null;

  const audience = env.EVERYAPP_APP_ID?.trim();
  if (!audience) return null;

  // Same fail-closed shape as the audience: a blank issuer must never silently
  // downgrade to accepting tokens from any issuer signed by a configured key.
  const issuer = env.EVERYAPP_IDENTITY_ISSUER?.trim();
  if (!issuer) return null;

  const keys = parseIdentityPublicKeys(env.EVERYAPP_IDENTITY_PUBLIC_KEYS);
  if (keys.length === 0) return null;

  // Pin the protected header BEFORE any signature work: rejects `alg: none` and
  // algorithm confusion (e.g. an HS256 token "signed" with the public key as
  // the HMAC secret) without ever consulting the key set.
  let header;
  try {
    header = decodeProtectedHeader(token);
  } catch {
    return null;
  }

  if (header.alg !== IDENTITY_ALG) return null;

  // Parsed strictly (matching the platform SDK): a set-but-falsy value like
  // "false" or "0" must not widen the accepted kid set.
  const allowDevKid =
    env.EVERYAPP_DEV === "1" || env.EVERYAPP_DEV?.toLowerCase() === "true";
  const allowedKids = allowDevKid
    ? [IDENTITY_KEY_ID, IDENTITY_DEV_KEY_ID]
    : [IDENTITY_KEY_ID];
  if (!header.kid || !allowedKids.includes(header.kid)) return null;

  const verifyOptions = {
    algorithms: [IDENTITY_ALG],
    audience,
    issuer,
    // jose only enforces `exp` when present; requiring it keeps the gateway's
    // 120s revocation bound even if a mint-side change ever drops the claim.
    requiredClaims: ["exp"],
  };

  // Try every configured key (current, then next) so gateway key rotation is a
  // var update, not a coordinated redeploy.
  let lastError: unknown;
  for (const pem of keys) {
    let payload;
    try {
      payload = (await jwtVerify(token, await keyFor(pem), verifyOptions))
        .payload;
    } catch (error) {
      lastError = error;
      continue;
    }

    // Only user identity tokens grant identity. The gateway's other token type
    // (the `typ: "public"` route marker, signed with the same key) must never
    // authenticate.
    if (payload.typ !== "user") return null;

    // The gateway always mints sub/email/org_id/org_role; a token without them
    // is not a valid identity, however it was signed.
    const sub = requiredClaim(payload.sub);
    const email = requiredClaim(payload.email);
    const orgId = requiredClaim(payload.org_id);
    const orgRole = requiredClaim(payload.org_role);
    if (!sub || !email || !orgId || !orgRole) return null;

    return { sub, email, orgId, orgRole };
  }

  // The rejection reason (expired, wrong issuer, stale key) only survives here,
  // and the caller can only report a bare 401. Log name + message only: jose
  // attaches the decoded payload (email, org id) to its error objects, which
  // must not end up in Worker logs.
  if (lastError) {
    console.error(
      "every-app identity token verification failed:",
      lastError instanceof Error
        ? `${lastError.name}: ${lastError.message}`
        : "non-Error rejection",
    );
  }

  return null;
}

import { base64url, exportSPKI, generateKeyPair, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EVERYAPP_IDENTITY_HEADER,
  parseIdentityPublicKeys,
  verifyGatewayIdentity,
  type GatewayIdentityEnv,
} from "./everyapp-identity";

// These tests mint REAL RS256 JWTs shaped like the ones the every-app gateway
// injects, and drive the verifier through every rejection path in the
// fail-closed contract: forged key, expiry, wrong aud/iss, alg confusion, wrong
// kid, and the public route marker.

const ISSUER = "https://gateway.example.test";
const APP_ID = "openseo";

let gatewayKey: CryptoKey;
let gatewayPublicPem: string;
let nextKey: CryptoKey;
let nextPublicPem: string;
let impostorKey: CryptoKey;

beforeAll(async () => {
  const gateway = await generateKeyPair("RS256", { extractable: true });
  const next = await generateKeyPair("RS256", { extractable: true });
  const impostor = await generateKeyPair("RS256", { extractable: true });

  gatewayKey = gateway.privateKey;
  gatewayPublicPem = await exportSPKI(gateway.publicKey);
  nextKey = next.privateKey;
  nextPublicPem = await exportSPKI(next.publicKey);
  impostorKey = impostor.privateKey;
});

beforeEach(() => {
  // The verifier logs the underlying jose failure for operators; the rejection
  // paths below are the expected outcome here, not noise worth printing.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

function mintWith(
  privateKey: CryptoKey,
  claims: Record<string, unknown> = {},
  options: {
    kid?: string;
    aud?: string;
    iss?: string;
    expiresIn?: string | number;
  } = {},
) {
  return new SignJWT({
    typ: "user",
    email: "person@example.com",
    org_id: "org-1",
    org_role: "owner",
    chan: "web",
    act: { sub: "user-123" },
    jti: "jti-1",
    scopes: ["*"],
    ...claims,
  })
    .setProtectedHeader({
      alg: "RS256",
      kid: options.kid ?? "everyapp-identity",
    })
    .setIssuer(options.iss ?? ISSUER)
    .setSubject("user-123")
    .setAudience(options.aud ?? APP_ID)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? "120s")
    .sign(privateKey);
}

function gatewayEnv(
  overrides: Partial<GatewayIdentityEnv> = {},
): GatewayIdentityEnv {
  return {
    EVERYAPP_IDENTITY_PUBLIC_KEYS: JSON.stringify([gatewayPublicPem]),
    EVERYAPP_IDENTITY_ISSUER: ISSUER,
    EVERYAPP_APP_ID: APP_ID,
    ...overrides,
  };
}

function headersWithToken(token?: string) {
  return new Headers(token ? { [EVERYAPP_IDENTITY_HEADER]: token } : {});
}

describe("verifyGatewayIdentity", () => {
  it("accepts a valid gateway-minted token and maps the claims", async () => {
    const token = await mintWith(gatewayKey);

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toEqual({
      sub: "user-123",
      email: "person@example.com",
      orgId: "org-1",
      orgRole: "owner",
    });
  });

  it("rejects a missing header", async () => {
    expect(
      await verifyGatewayIdentity(headersWithToken(), gatewayEnv()),
    ).toBeNull();
  });

  it("rejects a token signed by a different key", async () => {
    const token = await mintWith(impostorKey);

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toBeNull();
  });

  it("rejects an expired token", async () => {
    const token = await mintWith(
      gatewayKey,
      {},
      { expiresIn: Math.floor(Date.now() / 1000) - 60 },
    );

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toBeNull();
  });

  it("rejects a wrong audience", async () => {
    const token = await mintWith(gatewayKey, {}, { aud: "other-app" });

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toBeNull();
  });

  it("rejects a wrong issuer", async () => {
    const token = await mintWith(
      gatewayKey,
      {},
      { iss: "https://evil.example.test" },
    );

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toBeNull();
  });

  it("rejects alg:none before any signature work", async () => {
    const header = base64url.encode(
      JSON.stringify({ alg: "none", kid: "everyapp-identity" }),
    );
    const payload = base64url.encode(
      JSON.stringify({
        typ: "user",
        sub: "user-123",
        email: "person@example.com",
        org_id: "org-1",
        org_role: "owner",
        aud: APP_ID,
        iss: ISSUER,
        exp: Math.floor(Date.now() / 1000) + 120,
      }),
    );

    expect(
      await verifyGatewayIdentity(
        headersWithToken(`${header}.${payload}.`),
        gatewayEnv(),
      ),
    ).toBeNull();
  });

  it("rejects an unknown kid", async () => {
    const token = await mintWith(gatewayKey, {}, { kid: "some-other-key" });

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toBeNull();
  });

  it("rejects the dev kid unless EVERYAPP_DEV is explicitly enabled", async () => {
    const token = await mintWith(
      gatewayKey,
      {},
      { kid: "everyapp-identity-dev" },
    );

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toBeNull();
    // A set-but-falsy value — the natural way to write "off" — must not widen
    // the accepted kid set.
    expect(
      await verifyGatewayIdentity(
        headersWithToken(token),
        gatewayEnv({ EVERYAPP_DEV: "false" }),
      ),
    ).toBeNull();
    expect(
      await verifyGatewayIdentity(
        headersWithToken(token),
        gatewayEnv({ EVERYAPP_DEV: "1" }),
      ),
    ).not.toBeNull();
    expect(
      await verifyGatewayIdentity(
        headersWithToken(token),
        gatewayEnv({ EVERYAPP_DEV: "true" }),
      ),
    ).not.toBeNull();
  });

  it("rejects the public route marker (typ: public)", async () => {
    const token = await mintWith(gatewayKey, { typ: "public" });

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toBeNull();
  });

  it("rejects a token missing required identity claims", async () => {
    const token = await mintWith(gatewayKey, { email: undefined });

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toBeNull();
  });

  it("accepts a token signed with the second (next) key — rotation", async () => {
    const token = await mintWith(nextKey);

    expect(
      await verifyGatewayIdentity(
        headersWithToken(token),
        gatewayEnv({
          EVERYAPP_IDENTITY_PUBLIC_KEYS: JSON.stringify([
            gatewayPublicPem,
            nextPublicPem,
          ]),
        }),
      ),
    ).not.toBeNull();
  });

  it("fails closed when the key set is malformed", async () => {
    const token = await mintWith(gatewayKey);

    expect(
      await verifyGatewayIdentity(
        headersWithToken(token),
        gatewayEnv({ EVERYAPP_IDENTITY_PUBLIC_KEYS: "not json, not a pem[" }),
      ),
    ).toBeNull();
  });

  it("fails closed when EVERYAPP_APP_ID is unset, instead of skipping the audience check", async () => {
    const token = await mintWith(gatewayKey);

    expect(
      await verifyGatewayIdentity(
        headersWithToken(token),
        gatewayEnv({ EVERYAPP_APP_ID: undefined }),
      ),
    ).toBeNull();
  });

  it("fails closed when EVERYAPP_IDENTITY_ISSUER is unset, instead of skipping the issuer check", async () => {
    const token = await mintWith(gatewayKey);

    expect(
      await verifyGatewayIdentity(
        headersWithToken(token),
        gatewayEnv({ EVERYAPP_IDENTITY_ISSUER: undefined }),
      ),
    ).toBeNull();
    expect(
      await verifyGatewayIdentity(
        headersWithToken(token),
        gatewayEnv({ EVERYAPP_IDENTITY_ISSUER: "   " }),
      ),
    ).toBeNull();
  });

  it("rejects a correctly signed token that carries no exp claim", async () => {
    // jose only enforces `exp` when the claim is present; without the
    // requiredClaims pin this would be a permanent bearer credential.
    const token = await new SignJWT({
      typ: "user",
      email: "person@example.com",
      org_id: "org-1",
      org_role: "owner",
    })
      .setProtectedHeader({ alg: "RS256", kid: "everyapp-identity" })
      .setIssuer(ISSUER)
      .setSubject("user-123")
      .setAudience(APP_ID)
      .setIssuedAt()
      .sign(gatewayKey);

    expect(
      await verifyGatewayIdentity(headersWithToken(token), gatewayEnv()),
    ).toBeNull();
  });
});

describe("parseIdentityPublicKeys", () => {
  it("parses a JSON array of PEMs", () => {
    expect(parseIdentityPublicKeys('["a","b"]')).toEqual(["a", "b"]);
  });

  it("accepts a single bare PEM and unescapes newlines", () => {
    expect(parseIdentityPublicKeys("line1\\nline2")).toEqual(["line1\nline2"]);
  });

  it("returns empty on empty, undefined or invalid input", () => {
    expect(parseIdentityPublicKeys(undefined)).toEqual([]);
    expect(parseIdentityPublicKeys("")).toEqual([]);
    expect(parseIdentityPublicKeys("[]")).toEqual([]);
    expect(parseIdentityPublicKeys("[1,2]")).toEqual([]);
  });
});

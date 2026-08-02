import { describe, expect, it } from "vitest";
import { runSelfhostPreflight } from "./selfhost-preflight";

function itemFor(
  result: ReturnType<typeof runSelfhostPreflight>,
  name: string,
) {
  return result.items.find((item) => item.name === name);
}

describe("runSelfhostPreflight", () => {
  it("passes the stock Docker setup (local_noauth + DataForSEO key)", () => {
    const result = runSelfhostPreflight({
      AUTH_MODE: "local_noauth",
      DATAFORSEO_API_KEY: btoa("user@example.com:secret"),
    });

    expect(result.failed).toBe(false);
    expect(itemFor(result, "AUTH_MODE")?.level).toBe("ok");
    expect(itemFor(result, "DATAFORSEO_API_KEY")?.level).toBe("ok");
  });

  it("fails an invalid AUTH_MODE with the valid list", () => {
    const result = runSelfhostPreflight({ AUTH_MODE: "local-noauth" });

    expect(result.failed).toBe(true);
    expect(itemFor(result, "AUTH_MODE")?.message).toContain(
      "cloudflare_access, local_noauth, hosted",
    );
  });

  it("fails cloudflare_access mode without TEAM_DOMAIN and POLICY_AUD", () => {
    const result = runSelfhostPreflight({});

    expect(result.failed).toBe(true);
    const item = itemFor(result, "AUTH_MODE");
    expect(item?.message).toContain("TEAM_DOMAIN and POLICY_AUD");
    expect(item?.message).toContain("AUTH_MODE is unset");
  });

  it("fails a bare-hostname TEAM_DOMAIN with the https:// fix", () => {
    const result = runSelfhostPreflight({
      AUTH_MODE: "cloudflare_access",
      TEAM_DOMAIN: "your-team.cloudflareaccess.com",
      POLICY_AUD: "aud-tag",
    });

    expect(result.failed).toBe(true);
    expect(itemFor(result, "TEAM_DOMAIN")?.message).toContain("https://");
  });

  it("warns on a DataForSEO key that is not base64 login:password", () => {
    const result = runSelfhostPreflight({
      AUTH_MODE: "local_noauth",
      DATAFORSEO_API_KEY: "raw-dashboard-key",
    });

    expect(result.failed).toBe(false);
    expect(itemFor(result, "DATAFORSEO_API_KEY")?.level).toBe("warn");
    expect(itemFor(result, "DATAFORSEO_API_KEY")?.message).toContain("base64");
  });

  it("warns that GSC stays disabled on a short BETTER_AUTH_SECRET", () => {
    const result = runSelfhostPreflight({
      AUTH_MODE: "local_noauth",
      GOOGLE_CLIENT_ID: "id",
      GOOGLE_CLIENT_SECRET: "secret",
      BETTER_AUTH_SECRET: "too-short",
    });

    expect(itemFor(result, "Search Console")?.level).toBe("warn");
    expect(itemFor(result, "Search Console")?.message).toContain("32");
  });

  it("fails hosted mode listing every missing variable", () => {
    const result = runSelfhostPreflight({
      AUTH_MODE: "hosted",
      BETTER_AUTH_SECRET: "x".repeat(40),
    });

    expect(result.failed).toBe(true);
    const item = itemFor(result, "AUTH_MODE");
    expect(item?.message).toContain("BETTER_AUTH_URL");
    expect(item?.message).toContain("GOOGLE_CLIENT_ID");
    expect(item?.message).not.toContain("BETTER_AUTH_SECRET,");
  });

  it("passes everyapp_gateway mode with the deploy-provisioned identity vars", () => {
    const result = runSelfhostPreflight({
      AUTH_MODE: "everyapp_gateway",
      EVERYAPP_IDENTITY_PUBLIC_KEYS: '["-----BEGIN PUBLIC KEY-----"]',
      EVERYAPP_IDENTITY_ISSUER: "https://gateway.example.test",
      EVERYAPP_APP_ID: "openseo",
      DATAFORSEO_API_KEY: btoa("user@example.com:secret"),
    });

    expect(result.failed).toBe(false);
    expect(itemFor(result, "AUTH_MODE")?.level).toBe("ok");
  });

  it("fails everyapp_gateway mode listing every missing identity variable", () => {
    const result = runSelfhostPreflight({
      AUTH_MODE: "everyapp_gateway",
      EVERYAPP_IDENTITY_ISSUER: "https://gateway.example.test",
    });

    expect(result.failed).toBe(true);
    const item = itemFor(result, "AUTH_MODE");
    expect(item?.message).toContain("EVERYAPP_IDENTITY_PUBLIC_KEYS");
    expect(item?.message).toContain("EVERYAPP_APP_ID");
    expect(item?.message).not.toContain("EVERYAPP_IDENTITY_ISSUER,");
  });

  it("does not require Cloudflare Access variables in everyapp_gateway mode", () => {
    const result = runSelfhostPreflight({
      AUTH_MODE: "everyapp_gateway",
      EVERYAPP_IDENTITY_PUBLIC_KEYS: '["-----BEGIN PUBLIC KEY-----"]',
      EVERYAPP_IDENTITY_ISSUER: "https://gateway.example.test",
      EVERYAPP_APP_ID: "openseo",
    });

    expect(itemFor(result, "AUTH_MODE")?.message).not.toContain("TEAM_DOMAIN");
    expect(itemFor(result, "AUTH_MODE")?.message).not.toContain("POLICY_AUD");
  });

  it("mentions ALLOWED_HOST when unset", () => {
    const result = runSelfhostPreflight({ AUTH_MODE: "local_noauth" });

    expect(itemFor(result, "ALLOWED_HOST")?.level).toBe("info");
    expect(itemFor(result, "ALLOWED_HOST")?.message).toContain("reverse proxy");
  });
});

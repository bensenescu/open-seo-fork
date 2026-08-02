export default {
  id: "openseo",
  name: "OpenSEO",
  description: "Open-source SEO platform",
  main: "src/server.ts",
  compatibilityDate: "2025-09-02",
  resources: {
    d1: ["DB"],
    kv: ["KV", "OAUTH_KV"],
    r2: ["R2"],
    durableObjects: [
      { name: "ONBOARDING_CHAT", className: "OnboardingChatAgent" },
      { name: "SAM_CHAT", className: "SamChatAgent" },
    ],
  },
  vars: {
    AUTH_MODE: "everyapp_gateway",
    DATABASE_PROVIDER: "d1",
  },
  secrets: [
    {
      name: "DATAFORSEO_API_KEY",
      description:
        "Required for OpenSEO's keyword, SERP, backlink, audit, and rank-tracking data.",
      docsUrl:
        "https://github.com/every-app/open-seo/blob/main/docs/DATAFORSEO_API_KEY.md",
    },
  ],
  migrations: {
    engine: "d1-sql",
    dir: "drizzle",
    binding: "DB",
  },
  public: [],
  build: "AUTH_MODE=everyapp_gateway pnpm build",
} as const;

# Every App Self-Hosting

Host OpenSEO behind your own [Every App](https://github.com/every-app/every-app) gateway. The gateway handles sign-in, gives OpenSEO a subdomain on your domain, and reaches its private Worker over a service binding. OpenSEO has no public `workers.dev` URL in this mode.

Use this path if you already run an Every App gateway. Otherwise, use [Cloudflare self-hosting](./SELF_HOSTING_CLOUDFLARE.md) for an internet-facing standalone install or [Docker](./SELF_HOSTING_DOCKER.md) for a local one.

## Prerequisites

- Node 22.6 or newer and pnpm (`corepack enable` sets it up).
- Every App CLI 0.2.2 or newer. This version includes the portable resource support from [private-every-app PR #261](https://github.com/every-app/private-every-app/pull/261).
- A self-hosted Every App gateway on the same Cloudflare account, attached to a custom domain with a proxied wildcard DNS record. A `workers.dev` hostname cannot serve app subdomains.
- A deploy token created at `<your-gateway>/admin/tokens`.
- A Cloudflare account with R2 enabled. Activating R2 requires a payment method even when usage stays within its free tier.
- A DataForSEO account. See [DataForSEO API key setup](./DATAFORSEO_API_KEY.md).

## 1. Install OpenSEO

```bash
git clone https://github.com/every-app/open-seo.git
cd open-seo
corepack enable
pnpm install
```

Fork `every-app/open-seo` first and clone your fork instead if you want a repository you control.

## 2. Log in once

```bash
everyapp login
npx wrangler login
```

`everyapp login` asks for the gateway URL and deploy token. Wrangler authorizes the Cloudflare account where the gateway and OpenSEO Worker will run.

## 3. Deploy

```bash
everyapp app deploy
```

On the first deploy, the CLI securely prompts for `DATAFORSEO_API_KEY`. In CI, provide it as an environment variable and run:

```bash
everyapp app deploy --yes
```

The CLI reads [`everyapp.config.ts`](../everyapp.config.ts), provisions D1, KV, and R2, applies the D1 migrations, builds OpenSEO with its full Vite-generated Worker configuration, deploys a private Worker, registers it with the gateway, and reconciles the gateway service binding. The printed URL is where OpenSEO lives.

The Vite-generated configuration preserves OpenSEO's static assets, Workflows, cron trigger, Durable Object migrations, placement, compatibility flags, and observability settings. Every App replaces account-specific D1, KV, and R2 values with the resources it provisioned.

## 4. Validate setup

1. Open the URL printed by the deploy. For the default manifest it resembles `https://openseo-acme.example.com`, where `acme` is the gateway organization slug.
2. Sign in through the gateway if prompted.
3. Confirm OpenSEO loads and create a project.

## What you get

- OpenSEO at the gateway-assigned `https://openseo-<org-slug>.<gateway-domain>` hostname.
- No second OpenSEO login. The gateway is the only sign-in surface.
- One shared workspace per gateway organization. Every organization member sees the same projects, keywords, audits, and rank tracking.
- No anonymous routes. Every request, including `/api/health`, must carry a gateway-signed identity.

## Updating OpenSEO

```bash
git pull
pnpm install
everyapp app deploy
```

Redeploys reuse the deterministic D1, KV, and R2 resources and leave existing Worker secrets unchanged.

## Optional integrations

The manifest prompts only for the DataForSEO credential required by the core product. Add optional credentials directly to the private Worker after its first deploy. For example:

```bash
npx wrangler secret put OPENROUTER_API_KEY --name every-openseo
```

Google Search Console needs `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `BETTER_AUTH_SECRET`; add each with `wrangler secret put`, then use the gateway-assigned OpenSEO URL for the callback described in [Google Search Console setup](./SELF_HOSTING_GOOGLE_SEARCH_CONSOLE.md).

To disable anonymized self-host telemetry, set `OPENSEO_TELEMETRY_DISABLED` to `1` as a Worker secret. See [Operations](./SELF_HOSTING_CLOUDFLARE_OPERATIONS.md#telemetry) for what telemetry covers.

## MCP clients

MCP uses the gateway's OAuth rather than OpenSEO's hosted OAuth. Clients that support OAuth discovery can connect to `https://<open-seo-hostname>/mcp` and sign in through the gateway. Clients that only support static API tokens cannot use this mode.

## Troubleshooting

- `No everyapp.config.ts found`: run the command from the OpenSEO repository root and confirm the file exists on your branch.
- The CLI rejects `resources.r2`, `vars`, or `secrets`: install Every App CLI 0.2.2 or newer; older releases predate PR #261.
- The gateway is on `workers.dev`: redeploy it on a custom domain with `everyapp gateway deploy --domain <apex-domain>`.
- The app subdomain does not resolve: add the proxied wildcard DNS record for the gateway domain. For a deliberate pre-DNS test, use `everyapp app deploy --skip-dns-check`.
- The gateway rejects the deploy token: run `everyapp login` again with a current token.
- The gateway lacks the deploy API: update it with `everyapp gateway deploy`.
- No Every App gateway exists on the selected Cloudflare account: run `npx wrangler login` again and choose the account containing `every-app-gateway`.
- Server errors: inspect the `every-openseo` Worker logs in Cloudflare or run `npx wrangler tail every-openseo`.

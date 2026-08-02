import { AuthRepository } from "@/server/auth/repositories/AuthRepository";
import { slugify, toHex } from "./org-slug";

// Unlike Cloudflare Access / local_noauth (one synthetic org per user), the
// every-app gateway grants the app to a whole organization and tells us which
// one on every request. Members of the same gateway org therefore share one
// workspace, keyed by the gateway's org id.
const EVERYAPP_ORGANIZATION_NAME = "Team workspace";

// The gateway's org_role vocabulary is owner/admin/member; anything it adds
// later maps to the least-privileged role rather than being trusted.
const MAPPED_ORGANIZATION_ROLES = new Set(["owner", "admin"]);

function getEveryAppOrganizationId(orgId: string) {
  return `everyapp-${orgId}`;
}

function getEveryAppOrganizationSlug(orgId: string) {
  return `everyapp-${slugify(orgId)}-${toHex(orgId)}`;
}

function getOrganizationRole(orgRole: string) {
  const role = orgRole.trim().toLowerCase();
  return MAPPED_ORGANIZATION_ROLES.has(role) ? role : "member";
}

export async function ensureEveryAppOrganizationForUser(input: {
  userId: string;
  orgId: string;
  orgRole: string;
}) {
  const organizationId = getEveryAppOrganizationId(input.orgId);

  await AuthRepository.upsertDelegatedOrganization({
    id: organizationId,
    name: EVERYAPP_ORGANIZATION_NAME,
    slug: getEveryAppOrganizationSlug(input.orgId),
  });

  await AuthRepository.upsertOrganizationMember({
    id: `${organizationId}-${input.userId}`,
    organizationId,
    userId: input.userId,
    role: getOrganizationRole(input.orgRole),
  });

  return organizationId;
}

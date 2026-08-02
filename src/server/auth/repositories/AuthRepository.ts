import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { member, organization, user as authUser } from "@/db/schema";

type DelegatedOrganizationInput = {
  id: string;
  name: string;
  slug: string;
};

async function upsertDelegatedOrganization(input: DelegatedOrganizationInput) {
  await db
    .insert(organization)
    .values({
      id: input.id,
      name: input.name,
      slug: input.slug,
      logo: null,
      createdAt: new Date(),
      metadata: null,
    })
    .onConflictDoUpdate({
      target: organization.id,
      set: {
        name: input.name,
        slug: input.slug,
      },
    });
}

type OrganizationMemberInput = {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
};

async function upsertOrganizationMember(input: OrganizationMemberInput) {
  const existing = await db.query.member.findFirst({
    columns: { id: true, role: true },
    where: and(
      eq(member.organizationId, input.organizationId),
      eq(member.userId, input.userId),
    ),
  });

  if (!existing) {
    // Concurrent first-load requests all see "no row" and race to insert the
    // same deterministic id; onConflictDoNothing makes the losers no-ops.
    await db
      .insert(member)
      .values({
        id: input.id,
        organizationId: input.organizationId,
        userId: input.userId,
        role: input.role,
        createdAt: new Date(),
      })
      .onConflictDoNothing({ target: member.id });

    return;
  }

  if (existing.role !== input.role) {
    await db
      .update(member)
      .set({ role: input.role })
      .where(eq(member.id, existing.id));
  }
}

async function findFirstOrganizationIdForUser(userId: string) {
  const [existingMembership] = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt))
    .limit(1);

  return existingMembership?.organizationId ?? null;
}

async function getHostedUser(userId: string) {
  return db.query.user.findFirst({
    columns: {
      id: true,
      email: true,
      name: true,
    },
    where: eq(authUser.id, userId),
  });
}

export const AuthRepository = {
  upsertDelegatedOrganization,
  upsertOrganizationMember,
  findFirstOrganizationIdForUser,
  getHostedUser,
} as const;

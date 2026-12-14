import { and, eq } from 'drizzle-orm'
import { db } from './db.js'
import { channelIdentifiers } from './schema.js'

export type ChannelPlatform = 'telegram'

/** The Clerk user linked to a platform identity, or null when it is not linked. */
export const findClerkUserId = async (
  platform: ChannelPlatform,
  externalUserId: string
): Promise<string | null> => {
  const [row] = await db
    .select({ clerkUserId: channelIdentifiers.clerkUserId })
    .from(channelIdentifiers)
    .where(
      and(
        eq(channelIdentifiers.platform, platform),
        eq(channelIdentifiers.externalUserId, externalUserId)
      )
    )
    .limit(1)

  return row?.clerkUserId ?? null
}

/**
 * Link a platform identity to a Clerk user. Re-linking the same platform
 * identity replaces the old Clerk user, which is how a user moves their
 * Telegram account to another Clerk account after authorizing it again.
 */
export const linkChannelIdentifier = async (
  platform: ChannelPlatform,
  externalUserId: string,
  clerkUserId: string
): Promise<void> => {
  await db
    .insert(channelIdentifiers)
    .values({ platform, externalUserId, clerkUserId })
    .onConflictDoUpdate({
      target: [channelIdentifiers.platform, channelIdentifiers.externalUserId],
      set: { clerkUserId, linkedAt: new Date() },
    })
}

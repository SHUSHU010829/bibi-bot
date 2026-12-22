// MongoDB-backed voice session store. Survives bot restarts so users already
// in voice keep their original joinedAt and continue earning XP minute-by-minute.

import "colors";
import type { Client } from "discord.js";

interface UpsertArgs {
  userId: string;
  guildId: string;
  channelId?: string;
  joinedAt?: number;
  username?: string;
}

function key(userId: string, guildId: string) {
  return `${userId}-${guildId}`;
}

async function upsert(
  client: Client,
  { userId, guildId, channelId, joinedAt, username }: UpsertArgs,
) {
  if (!client.voiceSessionsCollection) return;
  try {
    await client.voiceSessionsCollection.updateOne(
      { userId, guildId },
      {
        $set: {
          channelId,
          username,
          updatedAt: new Date(),
        },
        $setOnInsert: {
          userId,
          guildId,
          joinedAt: joinedAt || Date.now(),
          createdAt: new Date(),
        },
      },
      { upsert: true }
    );
  } catch (e) {
    console.log(`[ERROR] voiceSessionStore upsert: ${e}`.red);
  }
}

async function remove(client: Client, userId: string, guildId: string) {
  if (!client.voiceSessionsCollection) return;
  try {
    await client.voiceSessionsCollection.deleteOne({ userId, guildId });
  } catch (e) {
    console.log(`[ERROR] voiceSessionStore remove: ${e}`.red);
  }
}

async function get(client: Client, userId: string, guildId: string) {
  if (!client.voiceSessionsCollection) return null;
  try {
    return await client.voiceSessionsCollection.findOne({ userId, guildId });
  } catch (e) {
    console.log(`[ERROR] voiceSessionStore get: ${e}`.red);
    return null;
  }
}

async function findAll(client: Client) {
  if (!client.voiceSessionsCollection) return [];
  try {
    return await client.voiceSessionsCollection.find({}).toArray();
  } catch (e) {
    console.log(`[ERROR] voiceSessionStore findAll: ${e}`.red);
    return [];
  }
}

export { key, upsert, remove, get, findAll };
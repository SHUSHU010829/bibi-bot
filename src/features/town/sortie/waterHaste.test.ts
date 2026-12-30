import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import { waterHasteBonus } from "./gather";

const HOUR = 60 * 60 * 1000;
const actor = { userId: "u", guildId: "g" };

function fakeClient(foodBuffs: unknown[], banquetEndsAt: number): Client {
  const profile = { userId: "u", guildId: "g", active_food_buffs: foodBuffs };
  return {
    miningProfilesCollection: {
      findOne: async () => profile,
      findOneAndUpdate: async () => profile,
      updateOne: async () => ({}),
    },
    guildClubMembersCollection: { findOne: async () => ({ guild_club_id: "c" }) },
    guildsClubCollection: {
      findOne: async () => ({
        guild_club_id: "c",
        level: 1,
        buildings: { harbor: 3 },
        active_banquet: { buffs: [{ type: "fishing_cooldown_pct", value: 10 }], expires_at: banquetEndsAt },
      }),
    },
  } as unknown as Client;
}

test("順風魚粥與深海盛宴換成水域收穫加成，漁港建築不重複計入", async () => {
  const buff = { type: "fish_haste", value: 0.15, expires_at: Date.now() + HOUR };
  const bonus = await waterHasteBonus(fakeClient([buff], Date.now() + HOUR), actor);
  assert.equal(Math.round(bonus * 100), 25);
});

test("料理與宴會過期就沒有加成", async () => {
  const buff = { type: "fish_haste", value: 0.15, expires_at: Date.now() - 1 };
  assert.equal(await waterHasteBonus(fakeClient([buff], Date.now() - 1), actor), 0);
});

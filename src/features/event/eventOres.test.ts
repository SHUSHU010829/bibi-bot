import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "discord.js";
import * as eventEngine from "./eventEngine";
import { buildBackpackView } from "../shop/backpackView";
import { defaultProfile } from "../mining/miningProfile";
import { priceOf, overflowLineText } from "../mining/overflowConfirm";
import sell = require("../../commands/mining/sell");

const eventOres = eventEngine.allEvents().flatMap((e) => eventEngine.eventExtraOres(e));

function fakeClient(backpack: Record<string, number>): Client {
  const profile = { ...defaultProfile("u", "g"), backpack };
  const col = {
    findOne: async () => profile,
    findOneAndUpdate: async () => profile,
    updateOne: async () => ({}),
  };
  return { miningProfilesCollection: col } as unknown as Client;
}

test("活動限定礦石：背包各頁看得到（不論活動是否生效）", async () => {
  assert.ok(eventOres.length > 0);
  for (const { key, def } of eventOres) {
    for (const category of ["ore", "mine"]) {
      const view = await buildBackpackView(fakeClient({ [key]: 4 }), {
        userId: "u",
        guildId: "g",
        displayName: "測試",
        category,
      });
      const text = JSON.stringify(view.components.map((c) => c.toJSON()));
      assert.ok(text.includes(def.name), `${category} 分類看不到 ${def.name}`);
    }
  }
});

test("活動限定礦石：/賣出 選單選得到，且選項沒有超過 Discord 上限而被截掉", () => {
  const json = JSON.parse(JSON.stringify(sell.data)) as { options: { choices?: { value: string }[] }[] };
  const values = (json.options[0].choices || []).map((c) => c.value);
  for (const { key } of eventOres) assert.ok(values.includes(`ore:${key}`), key);
  assert.ok(values.length < 25, "選項已達 25 個上限，可能有項目被截掉，請改用 autocomplete");
});

test("活動限定礦石：背包滿溢出時照價折幣並顯示中文名", () => {
  for (const { key, def } of eventOres) {
    assert.equal(priceOf(key), def.price);
    assert.ok(overflowLineText(key, 2, def.price * 2).includes(def.name));
  }
});

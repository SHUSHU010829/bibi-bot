// 指令註冊是整批覆蓋：任何一支超過 Discord 的限制，整批都會被拒收。
import { test } from "node:test";
import assert from "node:assert/strict";
import { ApplicationCommandOptionType } from "discord.js";

import getLocalCommands = require("./getLocalCommands");
import toCommandJSON = require("./commandData");

interface Option {
  type: number;
  name: string;
  description: string;
  required?: boolean;
  options?: Option[];
  choices?: { name: string; value: string | number }[];
}

const { Subcommand, SubcommandGroup } = ApplicationCommandOptionType;

const registered = () =>
  getLocalCommands()
    .filter((c) => !c.subcommandOnly && !c.deleted)
    .map((c) => ({ command: c, json: toCommandJSON(c.data) }));

function textSize(node: { name: string; description?: string; options?: Option[]; choices?: Option["choices"] }): number {
  return (
    node.name.length +
    (node.description?.length || 0) +
    (node.choices || []).reduce((n, c) => n + c.name.length + String(c.value).length, 0) +
    (node.options || []).reduce((n, o) => n + textSize(o), 0)
  );
}

function checkOptions(options: Option[], where: string) {
  assert.ok(options.length <= 25, `${where}：超過 25 個選項`);
  const names = options.map((o) => o.name);
  assert.equal(new Set(names).size, names.length, `${where}：選項重名`);
  let optionalSeen = false;
  for (const o of options) {
    assert.match(o.name, /^[-_\p{L}\p{N}]{1,32}$/u, `${where}/${o.name}`);
    assert.ok(o.description.length >= 1 && o.description.length <= 100, `${where}/${o.name}：說明長度`);
    if (o.type === Subcommand || o.type === SubcommandGroup) {
      checkOptions(o.options || [], `${where}/${o.name}`);
    } else if (o.required) {
      assert.ok(!optionalSeen, `${where}/${o.name}：必填欄位排在選填後面`);
    } else {
      optionalSeen = true;
    }
  }
}

test("註冊的指令在 Discord 上限內且不重名", () => {
  const all = registered();
  assert.ok(all.length <= 100, `指令 ${all.length} 個超過 100`);
  const names = all.map((c) => c.json.name);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
  for (const { json } of all) {
    const options = (json.options || []) as Option[];
    checkOptions(options, json.name);
    const size = textSize({ name: json.name, description: json.description, options });
    assert.ok(size <= 8000, `/${json.name}：文字 ${size} 超過 8000`);
  }
});

test("合併指令的每個子指令都接得到原本的指令", () => {
  let paths = 0;
  for (const { command, json } of registered()) {
    if (!command.route) continue;
    for (const option of (json.options || []) as Option[]) {
      const subs: [string | null, string][] =
        option.type === SubcommandGroup
          ? (option.options || []).map((s) => [option.name, s.name])
          : [[null, option.name]];
      for (const [group, sub] of subs) {
        const interaction = { options: { getSubcommand: () => sub, getSubcommandGroup: () => group } };
        assert.ok(command.route(interaction as never), `/${json.name} ${group || ""} ${sub} 沒有對應的指令`);
        paths += 1;
      }
    }
  }
  assert.ok(paths > 50);
});

test("子指令讀到的子指令名稱跟獨立存在時一樣", async () => {
  const seen: unknown[] = [];
  const byName = (name: string) => registered().find((c) => c.json.name === name)!.command;
  const call = async (name: string, group: string | null, sub: string) => {
    const interaction = { options: { getSubcommand: () => sub, getSubcommandGroup: () => group } };
    const child = byName(name).route!(interaction as never)!;
    const original = child.run;
    child.run = async (_client, i) => {
      seen.push([i.options.getSubcommandGroup(false), i.options.getSubcommand(false)]);
    };
    try {
      await byName(name).run({} as never, interaction as never);
    } finally {
      child.run = original;
    }
  };

  await call("伺服器管理", "票務", "proposal-start");
  await call("管理", "等級", "roles-set");
  await call("稱號", "卡號", "設定");
  await call("稱號", null, "設定");
  await call("dev", "lottery", "force-draw");
  await call("dev", "level", "givexp");

  assert.deepEqual(seen, [
    ["proposal", "start"],
    ["roles", "set"],
    [null, "設定"],
    [null, "設定"],
    [null, "force-draw"],
    ["level", "givexp"],
  ]);
});

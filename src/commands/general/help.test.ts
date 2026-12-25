// /help 的版面是照實際指令清單長出來的：指令一多就可能超過 Discord 的上限，
// 而超過時 editReply 會被拒收，玩家只看到選單沒反應。
import { test } from "node:test";
import assert from "node:assert/strict";

import help = require("./help");

const SNOWFLAKE = "1234567890123456789";

interface Node {
  type: number;
  content?: string;
  custom_id?: string;
  options?: { value: string }[];
  components?: Node[];
}

function flatten(node: Node, out: Node[] = []) {
  out.push(node);
  for (const child of node.components || []) flatten(child, out);
  return out;
}

function assertWithinLimits(payload: any, where: string) {
  const nodes = flatten(payload.components[0].toJSON());
  const chars = nodes.reduce((n, c) => n + (c.content?.length || 0), 0);
  assert.ok(chars <= 4000, `${where}：文字 ${chars} 字超過 4000`);
  assert.ok(nodes.length <= 40, `${where}：元件 ${nodes.length} 個超過 40`);
  for (const node of nodes) {
    assert.ok((node.options?.length || 0) <= 25, `${where}：選單超過 25 個選項`);
  }
  return nodes;
}

async function openHelp(admin: boolean) {
  let collect: (i: unknown) => Promise<unknown> = async () => {};
  let last: any;
  const message = {
    createMessageComponentCollector: () => ({
      on: (event: string, handler: any) => {
        if (event === "collect") collect = handler;
      },
      resetTimer() {},
    }),
  };
  const fetched = { size: 1, map: (fn: any) => ["銀行", "賣出"].map((name) => fn({ name, id: SNOWFLAKE })) };
  const interaction = {
    user: { id: "0" },
    memberPermissions: { has: () => admin },
    guild: { commands: { fetch: async () => fetched } },
    options: { getString: () => null },
    deferReply: async () => {},
    editReply: async (payload: unknown) => {
      last = payload;
      return message;
    },
  };
  await help.run!({} as never, interaction as never);
  const select = async (customId: string, value: string) => {
    await collect({
      user: { id: "0" },
      customId,
      values: [value],
      isStringSelectMenu: () => true,
      deferUpdate: async () => {},
    });
    return last;
  };
  return { home: last, select };
}

const optionsOf = (nodes: Node[], customId: string) =>
  nodes.find((n) => n.custom_id === customId)?.options?.map((o) => o.value) || [];

test("/help 每一頁（含每個指令的詳細頁）都在 Discord 上限內", async () => {
  const { home, select } = await openHelp(true);
  const categories = optionsOf(assertWithinLimits(home, "首頁"), "help_category");
  assert.ok(categories.includes("adventure"));
  assert.ok(categories.includes("admin"));

  for (const category of categories) {
    const page = assertWithinLimits(await select("help_category", category), category);
    const commands = optionsOf(page, "help_command");
    assert.ok(commands.length > 0, `${category} 沒有指令可選`);
    for (const name of commands) {
      assertWithinLimits(await select("help_command", name), `/${name}`);
    }
  }
});

test("/help 認得出子指令", async () => {
  const { select } = await openHelp(false);
  const nodes = assertWithinLimits(await select("help_command", "公會"), "/公會");
  assert.ok(nodes.some((n) => n.content?.includes("`/公會 建立`")));
});

test("/help 不對一般玩家列出管理指令", async () => {
  const { home } = await openHelp(false);
  const categories = optionsOf(assertWithinLimits(home, "首頁"), "help_category");
  assert.ok(!categories.includes("admin"));
});

async function lookup(query: string, admin: boolean) {
  let content = "";
  await help.run!({} as never, {
    user: { id: "0" },
    memberPermissions: { has: () => admin },
    guild: { commands: { fetch: async () => ({ size: 0, map: () => [] }) } },
    options: { getString: () => query },
    deferReply: async () => {},
    reply: async (p: { content: string }) => {
      content = p.content;
    },
    editReply: async () => {},
  } as never);
  return content;
}

test("/help 用舊名稱查得到新位置，管理指令只告訴管理員", async () => {
  assert.match(await lookup("/菜單 清單", false), /`\/菜單` 已併到 `\/吃什麼/);
  assert.match(await lookup("交易所 上架", false), /`\/市集 物物交換`/);
  assert.match(await lookup("level-admin roles", true), /`\/管理 等級`/);
  assert.doesNotMatch(await lookup("level-admin", false), /管理/);
  assert.match(await lookup("/zzz", false), /`\/zzz`/);
});

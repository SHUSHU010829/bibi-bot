import "../../testing/homeGuild";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ApplicationCommandOptionType, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { APIApplicationCommandOption } from "discord.js";
import { developersId, serverId } from "../../config";
import validate = require("./chatInputCommandValidator");
import getLocalCommands = require("../../utils/getLocalCommands");
import toCommandJSON = require("../../utils/commandData");
import type { BibiCommand } from "../../types/command";

const { Subcommand, SubcommandGroup } = ApplicationCommandOptionType;

const merged = (name: string) =>
  getLocalCommands().find((c) => !c.subcommandOnly && c.data.name === name)!;

function paths(command: BibiCommand): [string | null, string][] {
  const options = (toCommandJSON(command.data).options || []) as APIApplicationCommandOption[];
  return options.flatMap((o): [string | null, string][] => {
    if (o.type === SubcommandGroup) return (o.options || []).map((s) => [o.name, s.name]);
    return o.type === Subcommand ? [[null, o.name]] : [];
  });
}

let nextUser = 0;

async function call(
  name: string,
  [group, sub]: [string | null, string],
  { admin, userId = `u${nextUser++}` }: { admin: boolean; userId?: string },
) {
  const command = merged(name);
  const original = command.run;
  let ran = false;
  let replied = false;
  command.run = async () => {
    ran = true;
  };
  try {
    await validate({} as never, {
      isChatInputCommand: () => true,
      commandName: name,
      guildId: serverId,
      channelId: "channel",
      user: { id: userId, tag: userId },
      memberPermissions: new PermissionsBitField(admin ? PermissionFlagsBits.Administrator : 0n),
      guild: { members: { me: { permissions: new PermissionsBitField(PermissionFlagsBits.Administrator) } } },
      options: { getSubcommand: () => sub, getSubcommandGroup: () => group },
      reply: async () => {
        replied = true;
      },
    } as never);
  } finally {
    command.run = original;
  }
  return { ran, replied };
}

test("管理類母指令的每個子指令都擋下非管理員", async () => {
  for (const name of ["管理", "伺服器管理"]) {
    const all = paths(merged(name));
    assert.ok(all.length > 5);
    for (const path of all) {
      assert.deepEqual(await call(name, path, { admin: false }), { ran: false, replied: true }, `${name} ${path}`);
      assert.deepEqual(await call(name, path, { admin: true }), { ran: true, replied: false }, `${name} ${path}`);
    }
  }
});

test("/dev 只有開發者能用，管理員也不行", async () => {
  for (const path of paths(merged("dev"))) {
    assert.equal((await call("dev", path, { admin: true })).ran, false, `dev ${path}`);
  }
  // 開發者名單來自環境變數，測試環境是空的
  developersId.push("dev-user");
  const [first] = paths(merged("dev"));
  assert.equal((await call("dev", first, { admin: true, userId: "dev-user" })).ran, true);
});

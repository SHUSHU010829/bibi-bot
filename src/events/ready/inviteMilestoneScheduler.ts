// 每天清晨檢查被邀請的朋友有沒有留下來，達標就發下一期邀請獎勵。
import type { Client } from "discord.js";
import { inviteSystem } from "../../config";
import { settleMilestones } from "../../features/invite/settleMilestones";
import { registerCron } from "../../utils/cronRegistry";

export = (client: Client) => {
  if (!inviteSystem.enabled) return;
  registerCron(client, {
    name: "invite-milestones",
    label: "邀請獎勵分期發放",
    schedule: "30 5 * * *",
    timezone: inviteSystem.dailyResetTimezone,
    runner: () => settleMilestones(client),
  });
};

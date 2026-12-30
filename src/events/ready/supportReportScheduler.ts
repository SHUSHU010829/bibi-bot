import type { Client } from "discord.js";

import { support } from "../../config";
import { sendDigests } from "../../features/support/reportDigest";
import { registerCron } from "../../utils/cronRegistry";

async function supportReportScheduler(client: Client) {
  registerCron(client, {
    name: "support.reportDigest",
    label: "票務回報彙整",
    schedule: support.ticket.reportCron,
    timezone: support.ticket.timezone,
    runner: () => sendDigests(client),
  });
}

export = supportReportScheduler;

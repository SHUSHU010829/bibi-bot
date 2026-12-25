// /donation-admin — 抖內人工補發 / 查詢工具（dev only）
//
//   /donation-admin list                  列出未處理的 unmatched_donations
//   /donation-admin grant <trade_no> <user>  把一筆 unmatched 補發給指定使用者
//   /donation-admin info <trade_no>       查詢 donation_records / unmatched 紀錄
//   /donation-admin direct <user> <amount> [platform] [trade_no] [note]
//                                         直接補發整套權益（公告 / DM / 加成全上）；
//                                         免 unmatched，trade_no 留空則自動產生 MANUAL- 編號
//   /donation-admin sku <user> <sku> [amount] [platform] [trade_no] [note] [announce]
//                                         只發商品券（連續通行證），不含金幣 / 身分組 / 加成；
//                                         給「透過網站以外管道付款」的人補券用

import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  InteractionContextType,
  MessageFlags,
} from "discord.js";
import { DateTime } from "luxon";

import grantDonationPerks = require("../../features/donation/grantDonationPerks");
import grantSkuPerks = require("../../features/donation/grantSkuPerks");
import {
  tierForAmount,
  tierById,
  coinsForAmount,
  platformLabel,
  skuById,
  skuList,
} from "../../features/donation/code";
import type { DonationTier } from "../../features/donation/code";
import type { DonationRecordDoc } from "../../types/db/donation";
import type { BibiCommand } from "../../types/command";
import { errCode, errMessage } from "../../utils/errorInfo";
import type { ChatInputCommandInteraction, Client } from "discord.js";
import logger = require("../../utils/logger");

// 商品下拉：直接吃 donation.json 的 skus，新增商品不必改這支指令。
// 用 addChoices（非 autocomplete）→ Discord 保證送回 value，不會有貼上顯示字串的解析問題。
const SKU_CHOICES = skuList()
  .slice(0, 25)
  .map((s) => ({ name: `${s.name}（NT$${s.minAmount} 起）`, value: s.id }));

const PLATFORM_CHOICES = [
  { name: "其他管道（街口 / 轉帳…）", value: "manual" },
  { name: "歐付寶", value: "opay" },
  { name: "綠界", value: "ecpay" },
];

const command: BibiCommand = {
  subcommandOnly: true,
  devOnly: true,

  data: new SlashCommandBuilder()
    .setName("donation-admin")
    .setDescription("[DEV ONLY] 抖內管理工具")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub.setName("list").setDescription("列出未處理的對應失敗紀錄"),
    )
    .addSubcommand((sub) =>
      sub
        .setName("grant")
        .setDescription("把一筆 unmatched 補發給指定使用者")
        .addStringOption((o) =>
          o
            .setName("trade_no")
            .setDescription("平台交易編號（TradeNo）")
            .setRequired(true),
        )
        .addUserOption((o) =>
          o.setName("user").setDescription("要補發給誰").setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("info")
        .setDescription("查一筆抖內紀錄")
        .addStringOption((o) =>
          o
            .setName("trade_no")
            .setDescription("平台交易編號")
            .setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("direct")
        .setDescription("直接補發整套權益給指定使用者（公告 / DM / 加成全上）")
        .addUserOption((o) =>
          o.setName("user").setDescription("要補發給誰").setRequired(true),
        )
        .addIntegerOption((o) =>
          o
            .setName("amount")
            .setDescription("金額（NT$）")
            .setRequired(true)
            .setMinValue(1),
        )
        .addStringOption((o) =>
          o
            .setName("platform")
            .setDescription("平台（影響 DM / 公告顯示，預設歐付寶）")
            .addChoices(
              { name: "歐付寶", value: "opay" },
              { name: "綠界", value: "ecpay" },
            ),
        )
        .addStringOption((o) =>
          o
            .setName("trade_no")
            .setDescription("平台交易編號（沒有就留空，系統自動產生 MANUAL- 編號）"),
        )
        .addStringOption((o) =>
          o.setName("note").setDescription("備註 / 原始留言（選填）"),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName("sku")
        .setDescription("只發商品券給指定使用者（不含金幣 / 身分組 / 加成）")
        .addUserOption((o) =>
          o.setName("user").setDescription("要發給誰").setRequired(true),
        )
        .addStringOption((o) =>
          o
            .setName("sku")
            .setDescription("要發哪個商品")
            .setRequired(true)
            .addChoices(...SKU_CHOICES),
        )
        .addIntegerOption((o) =>
          o
            .setName("amount")
            .setDescription("實付金額（NT$，影響 DM / 公告顯示，預設為商品定價）")
            .setMinValue(0),
        )
        .addStringOption((o) =>
          o
            .setName("platform")
            .setDescription("付款管道（影響 DM 顯示，預設其他管道）")
            .addChoices(...PLATFORM_CHOICES),
        )
        .addStringOption((o) =>
          o
            .setName("trade_no")
            .setDescription("平台交易編號（沒有就留空，系統自動產生 MANUAL- 編號）"),
        )
        .addStringOption((o) =>
          o.setName("note").setDescription("備註 / 原始留言（選填）"),
        )
        .addBooleanOption((o) =>
          o
            .setName("announce")
            .setDescription("是否發頻道感謝公告（預設是；補償性發券可關掉）"),
        ),
    ),

  run: async (client, interaction) => {
    const sub = interaction.options.getSubcommand();
    if (sub === "list") return runList(client, interaction);
    if (sub === "grant") return runGrant(client, interaction);
    if (sub === "info") return runInfo(client, interaction);
    if (sub === "direct") return runDirect(client, interaction);
    if (sub === "sku") return runSku(client, interaction);
  },
};

export = command;

async function runList(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const unmatched = client.unmatchedDonationsCollection;
  if (!unmatched) return interaction.editReply("DB 未連線");

  const docs = await unmatched
    .find({ resolved: { $ne: true } })
    .sort({ createdAt: -1 })
    .limit(15)
    .toArray();

  if (!docs.length) {
    return interaction.editReply("沒有待處理的對應失敗紀錄 ✨");
  }

  const lines = docs.map((d, i) => {
    const ts = DateTime.fromJSDate(d.createdAt)
      .setZone("Asia/Taipei")
      .toFormat("MM/dd HH:mm");
    return [
      `**${i + 1}.** \`${d.tradeNo}\` · NT$${d.amountNtd} · ${d.platform}`,
      `　└ 留言：${d.patronNote || "(空)"}`,
      `　└ donor：${d.patronName || "(匿名)"} · code 嘗試：${d.codeAttempt || "(無)"} · ${ts}`,
    ].join("\n");
  });

  await interaction.editReply(
    `**未對應抖內（最新 ${docs.length} 筆）**\n\n${lines.join("\n\n")}\n\n` +
      `用 \`/donation-admin grant <trade_no> <user>\` 補發。`,
  );
}

async function runGrant(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const tradeNo = interaction.options.getString("trade_no", true);
  const user = interaction.options.getUser("user", true);
  const guildId = interaction.guildId as string;

  const records = client.donationRecordsCollection;
  const unmatched = client.unmatchedDonationsCollection;
  if (!records || !unmatched) return interaction.editReply("DB 未連線");

  // 1. 確認沒重複發
  const existing = await records.findOne({ tradeNo });
  if (existing) {
    return interaction.editReply(
      `這筆交易已經發放過了（user=<@${existing.userId}>）。`,
    );
  }

  // 2. 找 unmatched 紀錄拿金額 / 平台 / patron 資訊
  const unmatchedDoc = await unmatched.findOne({ tradeNo });
  if (!unmatchedDoc) {
    return interaction.editReply(
      `找不到 unmatched 紀錄 \`${tradeNo}\`。確認交易編號對嗎？`,
    );
  }
  if (unmatchedDoc.resolved) {
    return interaction.editReply("這筆 unmatched 紀錄已經標記為已處理。");
  }

  const tier = tierForAmount(unmatchedDoc.amountNtd);
  const record = {
    tradeNo,
    sessionId: null, // 補發沒有 session
    userId: user.id,
    guildId,
    amountNtd: unmatchedDoc.amountNtd,
    tierId: tier?.id || null,
    platform: unmatchedDoc.platform,
    patronName: unmatchedDoc.patronName || "",
    patronNote: unmatchedDoc.patronNote || "",
    perks: tier ? summaryFromTier(tier, unmatchedDoc.amountNtd) : null,
    grantedAt: new Date(),
    coinsGranted: false,
    roleGranted: false,
    itemsGranted: false,
    buffGranted: false,
    themeGranted: false,
    titleGranted: false,
    announced: false,
    dmSent: false,
    manualGrantBy: interaction.user.id,
  };

  // 3. insert record（unique tradeNo 防 race）
  try {
    await records.insertOne(record);
  } catch (err) {
    if (errCode(err) === 11000) {
      return interaction.editReply("這筆交易剛剛被別處發放了，請重新查詢。");
    }
    throw err;
  }

  // 4. 真實發放
  let updates: Awaited<ReturnType<typeof grantDonationPerks>> = {};
  try {
    updates = await grantDonationPerks(client, { record, tier });
  } catch (err) {
    logger.error(`manual grant perks: ${errMessage(err)}`);
  }

  if (Object.keys(updates).length > 0) {
    await records.updateOne(
      { tradeNo },
      { $set: { ...updates, updatedAt: new Date() } },
    );
  }

  // 5. 標 unmatched 為已處理
  await unmatched.updateOne(
    { tradeNo },
    {
      $set: {
        resolved: true,
        resolvedAt: new Date(),
        resolvedBy: interaction.user.id,
        resolvedTo: user.id,
      },
    },
  );

  const grantSummary = Object.entries(updates)
    .filter(([, v]) => v === true)
    .map(([k]) => k)
    .join(", ");

  await interaction.editReply(
    `✅ 已補發 NT$${unmatchedDoc.amountNtd}（${tier?.name || "未達門檻"}）給 <@${user.id}>。\n` +
      `成功項目：${grantSummary || "(無)"}\n` +
      `tradeNo \`${tradeNo}\``,
  );
}

// 直接補發整套權益：不需要 unmatched 紀錄，由管理員指定 user + 金額。
// 走與 webhook 完全相同的 grantDonationPerks（金幣 / 身分組 / 道具 / buff /
// 卡面 / 稱號 / DM / 頻道公告），用於 webhook 完全沒留紀錄的情況
// （例如 CheckMacValue 驗證失敗於寫入前中止）。
//   - 有平台交易編號 → 帶入並做冪等檢查、順手把對應 unmatched 標記已處理
//   - 沒有交易編號   → 自動產生 MANUAL- 前綴的合成編號
async function runDirect(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const user = interaction.options.getUser("user", true);
  const amountNtd = interaction.options.getInteger("amount", true);
  const platform = interaction.options.getString("platform") || "opay";
  const note = interaction.options.getString("note") || "";
  const inputTradeNo = interaction.options.getString("trade_no")?.trim();
  const guildId = interaction.guildId as string;

  const records = client.donationRecordsCollection;
  const unmatched = client.unmatchedDonationsCollection;
  if (!records) return interaction.editReply("DB 未連線");

  // 有給交易編號就用，否則合成 MANUAL- 前綴確保唯一
  const tradeNo =
    inputTradeNo || `MANUAL-${Date.now()}-${interaction.user.id.slice(-6)}`;

  // 冪等：避免同一筆交易重複發放
  const existing = await records.findOne({ tradeNo });
  if (existing) {
    return interaction.editReply(
      `這筆交易 \`${tradeNo}\` 已經發放過了（user=<@${existing.userId}>）。`,
    );
  }

  const tier = tierForAmount(amountNtd);
  const record = {
    tradeNo,
    sessionId: null,
    userId: user.id,
    guildId,
    amountNtd,
    tierId: tier?.id || null,
    platform,
    patronName: "",
    patronNote: note,
    perks: tier ? summaryFromTier(tier, amountNtd) : null,
    grantedAt: new Date(),
    coinsGranted: false,
    roleGranted: false,
    itemsGranted: false,
    buffGranted: false,
    themeGranted: false,
    titleGranted: false,
    announced: false,
    dmSent: false,
    manualGrantBy: interaction.user.id,
  };

  // insert record（unique tradeNo 防 race）
  try {
    await records.insertOne(record);
  } catch (err) {
    if (errCode(err) === 11000) {
      return interaction.editReply(
        "這筆交易剛剛被別處發放了，請重新查詢。",
      );
    }
    throw err;
  }

  // 真實發放整套權益（含 DM 與頻道公告）
  let updates: Awaited<ReturnType<typeof grantDonationPerks>> = {};
  try {
    updates = await grantDonationPerks(client, { record, tier });
  } catch (err) {
    logger.error(`direct grant perks: ${errMessage(err)}`);
  }

  if (Object.keys(updates).length > 0) {
    await records.updateOne(
      { tradeNo },
      { $set: { ...updates, updatedAt: new Date() } },
    );
  }

  // 若這個交易編號剛好有對應的 unmatched 紀錄，順手標記已處理
  if (inputTradeNo && unmatched) {
    await unmatched
      .updateOne(
        { tradeNo, resolved: { $ne: true } },
        {
          $set: {
            resolved: true,
            resolvedAt: new Date(),
            resolvedBy: interaction.user.id,
            resolvedTo: user.id,
          },
        },
      )
      .catch(() => {});
  }

  const grantSummary = Object.entries(updates)
    .filter(([, v]) => v === true)
    .map(([k]) => k)
    .join(", ");

  await interaction.editReply(
    `✅ 已直接補發 NT$${amountNtd}（${tier?.name || "未達門檻"}）給 <@${user.id}>。\n` +
      `平台：${platformLabel(platform)}　成功項目：${grantSummary || "(無)"}\n` +
      `tradeNo \`${tradeNo}\``,
  );
}

// 只發商品券：走與網站購買完全相同的 grantSkuPerks（發券 + 感謝 DM + 頻道公告），
// 但不碰依金額換算的方案回饋（金幣 / 身分組 / luck / 卡面 / 稱號）。
// 用途：玩家透過網站以外的管道付款（街口、轉帳、實體收款）時直接補券。
async function runSku(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const user = interaction.options.getUser("user", true);
  const skuId = interaction.options.getString("sku", true);
  const skuDef = skuById(skuId);
  if (!skuDef) {
    return interaction.editReply(
      `找不到商品 \`${skuId}\`。目前可發：${
        SKU_CHOICES.map((c) => c.name).join("、") || "(無，donation.json 沒有設定 skus)"
      }`,
    );
  }

  const amountNtd = interaction.options.getInteger("amount") ?? skuDef.minAmount;
  const platform = interaction.options.getString("platform") || "manual";
  const note = interaction.options.getString("note") || "";
  const announce = interaction.options.getBoolean("announce") ?? true;
  const inputTradeNo = interaction.options.getString("trade_no")?.trim();
  const guildId = interaction.guildId as string;

  const records = client.donationRecordsCollection;
  const unmatched = client.unmatchedDonationsCollection;
  if (!records) return interaction.editReply("DB 未連線");

  const tradeNo =
    inputTradeNo || `MANUAL-${Date.now()}-${interaction.user.id.slice(-6)}`;

  const existing = await records.findOne({ tradeNo });
  if (existing) {
    return interaction.editReply(
      `這筆交易 \`${tradeNo}\` 已經發放過了（user=<@${existing.userId}>）。`,
    );
  }

  const record = {
    tradeNo,
    sessionId: null,
    userId: user.id,
    guildId,
    amountNtd,
    tierId: null,
    skuId,
    platform,
    patronName: "",
    patronNote: note,
    perks: { sku: skuId, name: skuDef.name, item: skuDef.item, qty: skuDef.qty },
    grantedAt: new Date(),
    coinsGranted: false,
    roleGranted: false,
    itemsGranted: false,
    buffGranted: false,
    themeGranted: false,
    titleGranted: false,
    announced: false,
    // 管理員選擇不公告時記下來，info 才能顯示「—（略過）」而不是看起來像發送失敗的 ❌
    announceSkipped: !announce,
    dmSent: false,
    manualGrantBy: interaction.user.id,
  };

  try {
    await records.insertOne(record);
  } catch (err) {
    if (errCode(err) === 11000) {
      return interaction.editReply("這筆交易剛剛被別處發放了，請重新查詢。");
    }
    throw err;
  }

  let updates: Awaited<ReturnType<typeof grantDonationPerks>> = {};
  try {
    updates = await grantSkuPerks(client, { record, skuDef, announce });
  } catch (err) {
    logger.error(`sku grant perks: ${errMessage(err)}`);
  }

  if (Object.keys(updates).length > 0) {
    await records.updateOne(
      { tradeNo },
      { $set: { ...updates, updatedAt: new Date() } },
    );
  }

  if (inputTradeNo && unmatched) {
    await unmatched
      .updateOne(
        { tradeNo, resolved: { $ne: true } },
        {
          $set: {
            resolved: true,
            resolvedAt: new Date(),
            resolvedBy: interaction.user.id,
            resolvedTo: user.id,
          },
        },
      )
      .catch(() => {});
  }

  const lines = [
    `✅ 已發 **${skuDef.name}** 給 <@${user.id}>（只發券，未給金幣 / 身分組 / 加成）。`,
    `金額：NT$${amountNtd}　管道：${platformLabel(platform)}　tradeNo \`${tradeNo}\``,
    `入袋：${updates.itemsGranted ? "✅" : "❌"}　DM：${updates.dmSent ? "✅" : "❌（對方可能關私訊）"}　公告：${
      announce ? (updates.announced ? "✅" : "❌") : "— 已關閉"
    }`,
  ];
  if (amountNtd < skuDef.minAmount) {
    lines.push(
      `-# ⚠️ 實付 NT$${amountNtd} 低於此商品定價 NT$${skuDef.minAmount}，券仍已發出。`,
    );
  }
  if (!updates.itemsGranted) {
    lines.push(
      `-# ⚠️ 券沒進背包，請確認 grantSkuPerks 的 SKU_ITEM_FIELD 有對應到這個商品。`,
    );
  }

  await interaction.editReply(lines.join("\n"));
}

async function runInfo(client: Client, interaction: ChatInputCommandInteraction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const tradeNo = interaction.options.getString("trade_no", true);
  const records = client.donationRecordsCollection;
  const unmatched = client.unmatchedDonationsCollection;

  const record = await records?.findOne({ tradeNo });
  if (record) {
    const tz = "Asia/Taipei";
    const grantedAt = DateTime.fromJSDate(record.grantedAt).setZone(tz).toFormat("yyyy/MM/dd HH:mm:ss");
    const tier = record.tierId ? tierById(record.tierId) : null;
    // 商品（SKU）紀錄只會發道具，方案類 perk 一律 not-applicable。
    // 商品可能已從 config 下架，名稱與數量退回發放當下寫進 record.perks 的快照。
    // SKU 紀錄的 perks 是物件快照（方案類是字串陣列）
    const perkSnapshot =
      record.perks && !Array.isArray(record.perks) ? record.perks : null;
    const sku = record.skuId
      ? skuById(record.skuId) || {
          id: record.skuId,
          name: perkSnapshot?.name || "（已下架商品）",
          qty: perkSnapshot?.qty || 0,
        }
      : null;
    // 欄位名對齊 grantDonationPerks 真實寫入：dmSent / announced 是無 "Granted" 尾巴的特例
    // not-applicable（這個 tier 本來就沒這項 perk）顯示 — 而不是 ❌
    const FLAGS: {
      key: string;
      field: keyof DonationRecordDoc;
      applies: () => unknown;
    }[] = [
      { key: "coins",     field: "coinsGranted",  applies: () => !sku && !!tier?.coins },
      { key: "role",      field: "roleGranted",   applies: () => !sku && !!tier?.role },
      { key: "items",     field: "itemsGranted",  applies: () => (sku ? sku.qty > 0 : tier?.items && Object.values(tier.items).some(Boolean)) },
      { key: "buff",      field: "buffGranted",   applies: () => !sku && (tier?.luckBonus ?? 0) > 0 },
      { key: "theme",     field: "themeGranted",  applies: () => !sku && !!tier?.themeId },
      { key: "title",     field: "titleGranted",  applies: () => !sku && !!tier?.titleId },
      { key: "dm",        field: "dmSent",        applies: () => true },
      { key: "announced", field: "announced",     applies: () => !record.announceSkipped },
    ];
    const flags = FLAGS.map((f) => {
      if (!f.applies()) return `— ${f.key}`;
      return `${record[f.field] ? "✅" : "❌"} ${f.key}`;
    }).join("　");
    const kind = sku
      ? `商品：${sku.name}`
      : `Tier：${record.tierId || "(未達門檻)"}`;
    return interaction.editReply(
      [
        `**Donation Record \`${tradeNo}\`**`,
        `User：<@${record.userId}>　Guild：${record.guildId}`,
        `Amount：NT$${record.amountNtd}　Platform：${platformLabel(record.platform)}　${kind}`,
        `granted at ${grantedAt}` + (record.manualGrantBy ? `（人工補發 by <@${record.manualGrantBy}>）` : ""),
        `留言：${record.patronNote || "(空)"}`,
        ``,
        flags,
      ].join("\n"),
    );
  }

  const u = await unmatched?.findOne({ tradeNo });
  if (u) {
    return interaction.editReply(
      [
        `**Unmatched \`${tradeNo}\`** ${u.resolved ? "（已處理）" : "（待處理）"}`,
        `Amount：NT$${u.amountNtd}　Platform：${platformLabel(u.platform)}`,
        `Patron：${u.patronName || "(匿名)"}　留言：${u.patronNote || "(空)"}`,
        `code 嘗試：${u.codeAttempt || "(無)"}`,
        u.resolvedTo ? `補發給：<@${u.resolvedTo}>` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  return interaction.editReply(`找不到 trade_no \`${tradeNo}\` 對應紀錄。`);
}

function summaryFromTier(tier: DonationTier, amountNtd: number | null) {
  const list: string[] = [];
  const coins = amountNtd != null ? coinsForAmount(amountNtd) : tier.coins;
  if (coins) list.push(`${coins.toLocaleString()} 金幣`);
  return list;
}

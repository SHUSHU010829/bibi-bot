import {
  ContainerBuilder,
  TextDisplayBuilder,
  SectionBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";

import { guildWarehouse } from "../../../config";
import { COIN_EMOJI } from "../../../constants/coin";
import type { InventoryEntry, WarehouseSummary } from "./warehouseService";
import type { WarehouseItem } from "./warehouseSettings";
import type { GuildClub, GuildWarehouseLog } from "../../../types/db";
import type { CreateListingResult } from "./guildWarehouseListingService";
import type { GuildSellListing } from "./guildWarehouseListingService";
import {
  itemDef,
  allItemIds,
  capacityFor,
  perTakeMaxFor,
  resolveSettings,
  calcFee,
  marketValue,
} from "./warehouseSettings";

const COLOR_GOLD = 0xf1c40f;
const COLOR_SUCCESS = 0x2ecc71;
const COLOR_ERROR = 0xe74c3c;
const COLOR_INFO = 0x3498db;

const KIND_LABEL = { backpack: "礦石 / 作物", fish_bag: "魚類" };
type GroupKey =
  | "backpack_mining"
  | "backpack_farming"
  | "fish_bag"
  | "guild_only";
const KIND_ORDER: GroupKey[] = [
  "backpack_mining",
  "backpack_farming",
  "fish_bag",
  "guild_only",
];

const groupKey = (id: string, def: WarehouseItem): GroupKey => {
  if (def.kind === "fish_bag") return "fish_bag";
  if (def.kind === "veggie_bag") return "backpack_farming";
  if (def.kind === "guild_only") return "guild_only";
  return "backpack_mining";
};
const GROUP_TITLE: Record<GroupKey, string> = {
  backpack_mining: "⛏️ 礦石",
  backpack_farming: "🌾 作物",
  fish_bag: "🎣 魚類",
  guild_only: "🧱 公會加工品",
};
const GROUP_SHORT: Record<GroupKey, string> = {
  backpack_mining: "礦石",
  backpack_farming: "作物",
  fish_bag: "魚類",
  guild_only: "加工品",
};
const GROUP_EMOJI: Record<GroupKey, string> = {
  backpack_mining: "⛏️",
  backpack_farming: "🌾",
  fish_bag: "🎣",
  guild_only: "🧱",
};

type WarehouseViewKey = GroupKey | "home";
const VALID_VIEWS = new Set<string>(["home", ...KIND_ORDER]);
const normalizeView = (v: string): WarehouseViewKey =>
  VALID_VIEWS.has(v) ? (v as WarehouseViewKey) : "home";

type InventoryEntryWithDef = InventoryEntry & { def: WarehouseItem };

const buildTabRow = ({
  viewerId,
  view,
  groups,
}: {
  viewerId: string;
  view: WarehouseViewKey;
  groups: Record<GroupKey, InventoryEntryWithDef[]>;
}) => {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`gcw_tab_${viewerId}_home`)
      .setLabel("首頁")
      .setEmoji("📦")
      .setStyle(view === "home" ? ButtonStyle.Primary : ButtonStyle.Secondary)
  );
  for (const key of KIND_ORDER) {
    const list = groups[key] || [];
    const totalQty = list.reduce((s, it) => s + it.qty, 0);
    const btn = new ButtonBuilder()
      .setCustomId(`gcw_tab_${viewerId}_${key}`)
      .setLabel(`${GROUP_SHORT[key]} ${totalQty}`)
      .setEmoji(GROUP_EMOJI[key])
      .setStyle(view === key ? ButtonStyle.Primary : ButtonStyle.Secondary);
    if (totalQty === 0) btn.setDisabled(true);
    row.addComponents(btn);
  }
  return row;
};

const buildWarehouseContainer = ({
  viewerId,
  club,
  inventory,
  isManager,
  todayItemsTaken = [],
  todayTimesUsed = 0,
  netFlow7d = null,
  view = "home",
}: {
  viewerId: string;
  club: GuildClub;
  inventory: InventoryEntry[];
  isManager?: boolean;
  todayItemsTaken?: string[];
  todayTimesUsed?: number;
  netFlow7d?: number | null;
  view?: string;
}) => {
  const settings = resolveSettings(club);
  const container = new ContainerBuilder().setAccentColor(COLOR_GOLD);
  const activeView = normalizeView(view);
  // getInventory 的 def 與 allItemIds() 同源，不會有 def 是 null 的項目
  const inv = inventory as InventoryEntryWithDef[];

  const groups: Record<GroupKey, InventoryEntryWithDef[]> = {
    backpack_mining: [],
    backpack_farming: [],
    fish_bag: [],
    guild_only: [],
  };
  for (const it of inv) groups[groupKey(it.item_id, it.def)].push(it);

  const totalValue = inv.reduce(
    (s, it) => s + marketValue(it.item_id, it.qty),
    0
  );
  const takenLine =
    todayItemsTaken.length > 0
      ? `你今日已領：${todayItemsTaken.map((i) => itemDef(i)?.name || i).join("・")}（${todayTimesUsed}/${settings.dailyMaxTimes}）`
      : `你今日尚未領取（0/${settings.dailyMaxTimes}）`;

  const headerTail = activeView === "home" ? "" : ` ・ ${GROUP_TITLE[activeView]}`;
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `# 📦 ${club.name} 倉庫${headerTail}\nLv.${club.level}｜總價值 ≈ ${totalValue.toLocaleString()} ${COIN_EMOJI}\n${takenLine}`
    )
  );

  if (typeof netFlow7d === "number" && netFlow7d < 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# ⚠️ 近 7 天淨流出 ${Math.abs(netFlow7d).toLocaleString()} 幣，請會長留意倉庫資源走向。`
      )
    );
  }

  container.addActionRowComponents(buildTabRow({ viewerId, view: activeView, groups }));
  container.addSeparatorComponents(new SeparatorBuilder());

  if (activeView === "home") {
    const summaryLines: string[] = [];
    for (const key of KIND_ORDER) {
      const list = groups[key];
      if (!list || list.length === 0) continue;
      const nonZero = list.filter((it) => it.qty > 0);
      const totalQty = list.reduce((s, it) => s + it.qty, 0);
      const value = list.reduce((s, it) => s + marketValue(it.item_id, it.qty), 0);
      const takeable = nonZero.filter(
        (it) => it.available_qty > 0 && !todayItemsTaken.includes(it.item_id)
      ).length;
      const tail = takeable > 0 ? `　-# 可領 ${takeable} 種` : "";
      summaryLines.push(
        `**${GROUP_TITLE[key]}**　${nonZero.length} 種・共 ${totalQty}｜≈ ${value.toLocaleString()} ${COIN_EMOJI}${tail}`
      );
    }
    if (summaryLines.length === 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 倉庫目前空空如也，先用 `/公會 存入` 捐一些物資吧。"
        )
      );
    } else {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(summaryLines.join("\n"))
      );
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "-# 點上方分類按鈕進入該類別直接領取。"
        )
      );
    }

    const empties = inv.filter((it) => it.qty === 0).map((it) => it.def.name);
    if (empties.length > 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# 尚無：${empties.join("・")}`)
      );
    }
  } else {
    const list = groups[activeView] || [];
    const visible = list.filter((it) => it.qty > 0);
    const emptiesInCat = list.filter((it) => it.qty === 0).map((it) => it.def.name);

    if (visible.length === 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 此分類目前沒有可領取的物品。`
        )
      );
    } else {
      for (const it of visible) {
        const cap = capacityFor(it.item_id, club.level, club.warehouse_settings, club);
        const protTail =
          it.protected_qty > 0 && it.next_unlock_at
            ? `（${it.protected_qty} 保護中，<t:${Math.floor(it.next_unlock_at / 1000)}:R> 解鎖）`
            : "";
        const personalCap = perTakeMaxFor(it.item_id, club.warehouse_settings);
        const maxTake = Math.min(personalCap, it.available_qty);
        const takeable = maxTake > 0 && !todayItemsTaken.includes(it.item_id);
        const canConsign = isManager && it.available_qty > 0 && !it.def.craftedOnly;

        let tail = "";
        if (!takeable) {
          if (todayItemsTaken.includes(it.item_id)) tail = "　-# 今日已領";
          else if (it.available_qty === 0) tail = "　-# 可取 0（保護中）";
        }
        const mainText = `${it.def.emoji} **${it.def.name}** ${it.qty} / ${cap}${protTail}${tail}`;

        const buttons: ButtonBuilder[] = [];
        if (takeable) {
          buttons.push(
            new ButtonBuilder()
              .setCustomId(`gcw_takeopen_${viewerId}_${it.item_id}_${maxTake}`)
              .setLabel(`領取（≤ ${maxTake}）`)
              .setStyle(ButtonStyle.Success)
          );
        }
        if (canConsign) {
          const consignMax = Math.min(
            it.available_qty,
            guildWarehouse?.consignment?.perTakeMaxBackpack || 200
          );
          buttons.push(
            new ButtonBuilder()
              .setCustomId(`gcw_consign_${viewerId}_${it.item_id}_${consignMax}`)
              .setLabel(`寄售（≤ ${consignMax}）`)
              .setEmoji("🏰")
              .setStyle(ButtonStyle.Primary)
          );
        }

        if (buttons.length === 1) {
          container.addSectionComponents(
            new SectionBuilder()
              .addTextDisplayComponents(new TextDisplayBuilder().setContent(mainText))
              .setButtonAccessory(buttons[0])
          );
        } else if (buttons.length > 1) {
          container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(mainText)
          );
          container.addActionRowComponents(
            new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons)
          );
        } else {
          container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(mainText)
          );
        }
      }
    }

    if (emptiesInCat.length > 0) {
      container.addSeparatorComponents(new SeparatorBuilder());
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# 此類尚無：${emptiesInCat.join("・")}`)
      );
    }
  }

  container.addSeparatorComponents(new SeparatorBuilder());
  const footer = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`gcw_help_${viewerId}`)
      .setLabel("怎麼存？")
      .setEmoji("❓")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`gcw_refresh_${viewerId}_${view}`)
      .setLabel("重新整理")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary)
  );
  if (isManager) {
    footer.addComponents(
      new ButtonBuilder()
        .setCustomId(`gcw_log_${viewerId}`)
        .setLabel("紀錄")
        .setEmoji("📜")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`gcw_settings_${viewerId}`)
        .setLabel("倉庫設定")
        .setEmoji("⚙️")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`gcw_ptm_${viewerId}`)
        .setLabel("物品上限")
        .setEmoji("🔧")
        .setStyle(ButtonStyle.Secondary)
    );
  }
  container.addActionRowComponents(footer);

  return container;
};

const buildDepositSuccessContainer = ({
  userId,
  club,
  itemDefArg,
  deposited,
  newTotal,
  capacity,
  availableAt,
  marketValueAmount,
  contributionAdded,
}: {
  userId: string;
  club: GuildClub;
  itemDefArg: WarehouseItem;
  deposited: number;
  newTotal: number;
  capacity: number;
  availableAt: Date;
  marketValueAmount: number;
  contributionAdded: number;
}) => {
  const container = new ContainerBuilder()
    .setAccentColor(COLOR_SUCCESS)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ✅ <@${userId}> 向「${club.name}」倉庫存入 ${itemDefArg.emoji} ${itemDefArg.name} ×${deposited}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `倉庫 ${itemDefArg.name}：${newTotal} / ${capacity}\n市價 ${marketValueAmount.toLocaleString()} ${COIN_EMOJI}｜公會貢獻 +${contributionAdded}`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 保護至 <t:${Math.floor(availableAt.getTime() / 1000)}:R>，期間全員都不能領取。`
      )
    );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`gcw_refresh_${userId}`)
      .setLabel("查看倉庫")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Secondary)
  );
  container.addActionRowComponents(row);
  return container;
};

const buildWithdrawSuccessContainer = ({
  userId,
  club,
  itemDefArg,
  withdrawn,
  fee,
  newTotal,
  dailyRemaining,
  dailyMax,
}: {
  userId: string;
  club: GuildClub;
  itemDefArg: WarehouseItem;
  withdrawn: number;
  fee: number;
  newTotal: number;
  dailyRemaining: number;
  dailyMax: number;
}) => {
  const container = new ContainerBuilder()
    .setAccentColor(COLOR_SUCCESS)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ✅ <@${userId}> 從「${club.name}」倉庫領取 ${itemDefArg.emoji} ${itemDefArg.name} ×${withdrawn}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `手續費 -${fee} ${COIN_EMOJI}（已入金庫）\n倉庫剩餘：${newTotal}\n今日額度：${dailyMax - dailyRemaining}/${dailyMax}`
      )
    );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`gcw_refresh_${userId}`)
      .setLabel("查看倉庫")
      .setEmoji("📦")
      .setStyle(ButtonStyle.Secondary)
  );
  container.addActionRowComponents(row);
  return container;
};

const buildErrorContainer = ({
  title,
  body,
  hint,
}: {
  title: string;
  body: string;
  hint?: string;
}) => {
  const c = new ContainerBuilder()
    .setAccentColor(COLOR_ERROR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`))
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  if (hint)
    c.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${hint}`));
  return c;
};

const buildLogContainer = ({
  club,
  entries,
  isVice,
}: {
  club: GuildClub;
  entries: GuildWarehouseLog[];
  isVice?: boolean;
}) => {
  const container = new ContainerBuilder()
    .setAccentColor(COLOR_INFO)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# 📜 ${club.name} 倉庫紀錄（近 30 天）`)
    );

  const leaderId = club.leader_id;
  const totals = { in: 0, out: 0, leaderNet: 0, leaderFeeBack: 0 };
  for (const e of entries) {
    if (e.action === "deposit") totals.in += e.market_value || 0;
    else if (e.action === "withdraw") {
      totals.out += e.market_value || 0;
      if (e.user_id === leaderId) {
        totals.leaderNet += (e.market_value || 0) - (e.fee || 0);
        totals.leaderFeeBack += e.fee || 0;
      }
    }
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `-# 近 30 天會長淨領取價值：${totals.leaderNet.toLocaleString()} 幣（含手續費回流 ${totals.leaderFeeBack.toLocaleString()} 幣）\n-# 總流入：${totals.in.toLocaleString()}　總流出：${totals.out.toLocaleString()}`
    )
  );

  container.addSeparatorComponents(new SeparatorBuilder());
  const recent = entries.slice(0, 20);
  if (recent.length === 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# 尚無紀錄。`)
    );
  } else {
    const VERB: Record<string, string> = {
      deposit: "📥 存",
      withdraw: "📤 取",
      consign_listed: "🏷️ 寄售",
      consign_sold: "💰 售出",
      consign_returned: "↩️ 退回",
    };
    const lines = recent.map((e) => {
      const ts = Math.floor(new Date(e.created_at).getTime() / 1000);
      const def = itemDef(e.item_id);
      const name = def ? `${def.emoji} ${def.name}` : e.item_id;
      const verb = VERB[e.action] || "・";
      let tail = "";
      if (e.action === "withdraw")
        tail = `（-${(e.fee || 0).toLocaleString()} 幣手續費）`;
      else if (e.action === "consign_listed")
        tail = `（${(e.price || 0).toLocaleString()} 幣標價）`;
      else if (e.action === "consign_sold")
        tail = `（+${(e.price || 0).toLocaleString()} 幣入金庫）`;
      return `<t:${ts}:R>　${verb} <@${e.user_id}>　${name} ×${e.qty}${tail}`;
    });
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(lines.join("\n"))
    );
  }
  return container;
};

const TAKE_MODAL_PREFIX = "gcw_takedo_";

const buildTakeModal = ({
  userId,
  club,
  itemId,
  maxTake,
}: {
  userId: string;
  club: GuildClub;
  itemId: string;
  maxTake: number;
}) => {
  const def = itemDef(itemId);
  const oneFee = calcFee(itemId, 1, club);
  const maxFee = calcFee(itemId, maxTake, club);
  const modal = new ModalBuilder()
    .setCustomId(`${TAKE_MODAL_PREFIX}${userId}_${itemId}`)
    .setTitle(`領取 ${def?.name || itemId}`.slice(0, 45));

  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("qty")
        .setLabel(`數量（1～${maxTake}）`)
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(4)
        .setPlaceholder(
          maxTake === 1
            ? `1 顆扣 ${oneFee} 幣手續費`
            : `1 顆 -${oneFee}、領滿 ${maxTake} 顆 -${maxFee} 幣`
        )
        .setValue(String(maxTake))
    )
  );
  return modal;
};

const PTM_MODAL_MAX_ROWS = 5;

const PTM_KINDS = [
  { key: "mining", name: "礦石", emoji: "⛏️", kind: "backpack" },
  { key: "farming", name: "作物", emoji: "🌾", kind: "veggie_bag" },
  { key: "fish", name: "魚類", emoji: "🎣", kind: "fish_bag" },
];

// Modal 最多 5 個 ActionRow，一個分類的物品超過 5 種就自動切頁（key 補 -2、-3…），
// 否則 Discord 會整個拒收（魔晶礦讓礦石變成 6 種時就踩過一次）。
const buildPtmGroups = () => {
  const groups: Record<
    string,
    { label: string; buttonLabel: string; emoji: string; items: string[] }
  > = {};
  for (const g of PTM_KINDS) {
    const ids = allItemIds().filter((id) => itemDef(id)?.kind === g.kind);
    const pages = Math.max(1, Math.ceil(ids.length / PTM_MODAL_MAX_ROWS));
    for (let page = 1; page <= pages; page++) {
      const suffix = pages > 1 ? `（${page}/${pages}）` : "";
      groups[page === 1 ? g.key : `${g.key}-${page}`] = {
        label: `${g.emoji} ${g.name}${suffix}`,
        emoji: g.emoji,
        buttonLabel: `${g.name}${pages > 1 ? ` ${page}` : ""}`,
        items: ids.slice((page - 1) * PTM_MODAL_MAX_ROWS, page * PTM_MODAL_MAX_ROWS),
      };
    }
  }
  return groups;
};

const PTM_GROUPS = buildPtmGroups();

const itemsInPtmGroup = (group: string): string[] =>
  PTM_GROUPS[group]?.items || [];

const buildPerTakeMaxPickerContainer = ({
  userId,
  club,
}: {
  userId: string;
  club: GuildClub;
}) => {
  const container = new ContainerBuilder()
    .setAccentColor(COLOR_INFO)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🔧 「${club.name}」物品單次提領上限`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        "選擇要編輯的分類，每個物品可獨立設定單次提領上限（受設計範圍 clamp）。\n" +
          "-# 留空即恢復預設值。"
      )
    );
  const entries = Object.entries(PTM_GROUPS);
  for (let i = 0; i < entries.length; i += 5) {
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...entries.slice(i, i + 5).map(([group, def]) =>
        new ButtonBuilder()
          .setCustomId(`gcw_ptmopen_${userId}_${group}`)
          .setLabel(def.buttonLabel)
          .setEmoji(def.emoji)
          .setStyle(ButtonStyle.Primary)
      )
    );
    container.addActionRowComponents(row);
  }
  return container;
};

const PTM_MODAL_PREFIX = "gcw_ptmdo_";

const buildPerTakeMaxUpdatedContainer = ({
  club,
  applied,
  userId,
  group,
}: {
  club: GuildClub;
  applied: Record<string, number | null>;
  userId: string;
  group: string;
}) => {
  const def = PTM_GROUPS[group];
  const lines = Object.entries(applied).map(([id, v]) => {
    const d = itemDef(id);
    const name = d ? `${d.emoji} ${d.name}` : id;
    return `・${name}：${v == null ? "預設" : v}`;
  });
  return new ContainerBuilder()
    .setAccentColor(COLOR_SUCCESS)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ✅ 「${club.name}」${def?.label || group} 提領上限已更新`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(lines.join("\n") || "-# 沒有變更")
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 由 <@${userId}> 更新。輸入空白即恢復預設。`
      )
    );
};

const buildPerTakeMaxModal = ({
  userId,
  club,
  group,
}: {
  userId: string;
  club: GuildClub;
  group: string;
}) => {
  const def = PTM_GROUPS[group];
  if (!def) return null;
  const ids = itemsInPtmGroup(group);
  const cur = club?.warehouse_settings?.perTakeMax || {};
  const modal = new ModalBuilder()
    .setCustomId(`${PTM_MODAL_PREFIX}${userId}_${group}`)
    .setTitle(`${def.label.replace(/^\S+\s*/, "")}單次提領上限`.slice(0, 45));

  for (const id of ids) {
    const d = itemDef(id)!;
    const [lo, hi] = d.perTakeMaxRange;
    const current = cur[id];
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId(id)
          .setLabel(`${d.name}（${lo}–${hi}，留空＝預設）`.slice(0, 45))
          .setStyle(TextInputStyle.Short)
          .setRequired(false)
          .setMaxLength(4)
          .setPlaceholder(
            `預設 ${d.perTakeMaxDefault}${current != null ? `，目前 ${current}` : ""}`
          )
          .setValue(current != null ? String(current) : "")
      )
    );
  }
  return modal;
};

const CONSIGN_MODAL_PREFIX = "gcw_consigndo_";

const buildConsignModal = ({
  userId,
  itemId,
  maxQty,
}: {
  userId: string;
  itemId: string;
  maxQty: number;
}) => {
  const def = itemDef(itemId);
  const unit = def?.unitPrice || 1;
  const minPriceFactor =
    guildWarehouse?.consignment?.minPriceFactor ?? 0.5;
  const minOne = Math.max(1, Math.ceil(unit * minPriceFactor));
  const minMax = Math.max(1, Math.ceil(unit * maxQty * minPriceFactor));
  const modal = new ModalBuilder()
    .setCustomId(`${CONSIGN_MODAL_PREFIX}${userId}_${itemId}`)
    .setTitle(`寄售 ${def?.name || itemId}`.slice(0, 45));

  modal.addComponents(
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("qty")
        .setLabel(`數量（1～${maxQty}）`)
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(4)
        .setPlaceholder(`目前倉庫可上架 ${maxQty} 個`)
        .setValue(String(maxQty))
    ),
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId("price")
        .setLabel(`總售價（最低 ${minOne}/個・市價參考 ${unit}/個）`)
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(10)
        .setPlaceholder(
          `1 個下限 ${minOne}、${maxQty} 個下限 ${minMax}（成交後全額進公會金庫）`
        )
    )
  );
  return modal;
};

const SETTINGS_MODAL_PREFIX = "gcw_settings_modal_";

const buildSettingsModal = ({
  userId,
  club,
}: {
  userId: string;
  club: GuildClub;
}) => {
  const w = guildWarehouse?.withdraw || {};
  const cur = club?.warehouse_settings || {};
  const settings = resolveSettings(club);
  const modal = new ModalBuilder()
    .setCustomId(`${SETTINGS_MODAL_PREFIX}${userId}`)
    .setTitle(`「${club.name}」倉庫設定`.slice(0, 45));

  const mk = (
    id: string,
    label: string,
    placeholder: string,
    value: string | undefined,
  ) =>
    new ActionRowBuilder<TextInputBuilder>().addComponents(
      new TextInputBuilder()
        .setCustomId(id)
        .setLabel(label)
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder(placeholder)
        .setValue(value ?? "")
    );

  modal.addComponents(
    mk(
      "dailyMaxTimes",
      `每日次數（${w.dailyMaxTimesRange[0]}–${w.dailyMaxTimesRange[1]}，留空＝預設）`,
      `預設 ${w.dailyMaxTimesDefault}，目前 ${settings.dailyMaxTimes}`,
      cur.dailyMaxTimes != null ? String(cur.dailyMaxTimes) : ""
    ),
    mk(
      "feeRate",
      `手續費率（${w.feeRateRange[0] * 100}%–${w.feeRateRange[1] * 100}%）`,
      `預設 ${w.feeRateDefault * 100}%，目前 ${(settings.feeRate * 100).toFixed(1)}%`,
      cur.feeRate != null ? String(cur.feeRate) : ""
    ),
    mk(
      "tenureHours",
      `入會時間門檻 / 小時（${w.tenureHoursRange[0]}–${w.tenureHoursRange[1]}）`,
      `預設 ${w.tenureHoursDefault}h，目前 ${settings.tenureHours}h`,
      cur.tenureHours != null ? String(cur.tenureHours) : ""
    ),
    mk(
      "minContribution",
      `最低貢獻門檻（${w.minContributionRange[0]}–${w.minContributionRange[1]}）`,
      `預設 ${w.minContributionDefault}，目前 ${settings.minContribution}`,
      cur.minContribution != null ? String(cur.minContribution) : ""
    )
  );
  return modal;
};

const formatSettingValue = (key: string, value: number | null | undefined) => {
  if (value == null) return "預設";
  if (key === "feeRate") return `${(value * 100).toFixed(1)}%`;
  if (key === "tenureHours") return `${value} 小時`;
  return String(value);
};

const SETTING_LABEL: Record<string, string> = {
  dailyMaxTimes: "每日次數",
  feeRate: "手續費率",
  tenureHours: "入會時間門檻",
  minContribution: "最低貢獻",
};

const buildSettingsUpdatedContainer = ({
  club,
  applied,
  userId,
}: {
  club: GuildClub;
  applied: Record<string, number | null>;
  userId: string;
}) => {
  const lines = Object.entries(applied).map(
    ([k, v]) => `・${SETTING_LABEL[k] || k}：${formatSettingValue(k, v)}`
  );
  return new ContainerBuilder()
    .setAccentColor(COLOR_SUCCESS)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ⚙️ 「${club.name}」倉庫設定已更新`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(lines.join("\n"))
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 由 <@${userId}> 更新。輸入空白即恢復預設。`
      )
    );
};

const buildConsignErrorContainer = (
  result: Extract<CreateListingResult, { ok: false }>,
  itemId: string,
) => {
  const name = itemDef(itemId)?.name || itemId;
  const { reason } = result;
  if (reason === "disabled")
    return buildErrorContainer({ title: "🔧 公會寄售未啟用", body: "目前無法使用此功能。" });
  if (reason === "not_in_club")
    return buildErrorContainer({ title: "🏰 你還沒加入公會", body: "寄售是公會專屬功能。" });
  if (reason === "not_manager")
    return buildErrorContainer({
      title: "🚫 僅會長 / 副會長可上架寄售",
      body: "請會長或副會長使用。",
    });
  if (reason === "club_missing")
    return buildErrorContainer({ title: "❌ 公會資料異常", body: "公會已不存在。" });
  if (reason === "unknown_item")
    return buildErrorContainer({
      title: "❌ 未知物品",
      body: `「${itemId}」不在倉庫支援清單。`,
    });
  if (reason === "invalid_qty")
    return buildErrorContainer({ title: "❌ 數量無效", body: "請輸入正整數。" });
  if (reason === "invalid_price")
    return buildErrorContainer({ title: "❌ 售價無效", body: "請輸入正整數。" });
  if (reason === "qty_over_limit")
    return buildErrorContainer({
      title: "❌ 超過單次上架上限",
      body: `${name} 單次最多 ${result.limit} 個，你輸入 ${result.asked}。`,
      hint: "想清更多分多筆上架。",
    });
  if (reason === "price_too_low")
    return buildErrorContainer({
      title: "❌ 售價過低",
      body: `${name} 此批最低售價 ${result.minPrice.toLocaleString()} ${COIN_EMOJI}，你出 ${result.asked.toLocaleString()}。`,
      hint: "防止傾銷的最低保護價（市價 50%）。",
    });
  if (reason === "too_many")
    return buildErrorContainer({
      title: "❌ 公會寄售已達上限",
      body: `目前已有 ${result.count}/${result.max} 筆寄售中。`,
      hint: "等舊單成交、過期或下架後再上新單。",
    });
  if (reason === "warehouse_not_enough_available")
    return buildErrorContainer({
      title: "❌ 倉庫可上架數量不足",
      body: `${name} 目前可上架數量不足，可能有保護中庫存或其他寄售佔用。`,
      hint: "用 /公會 倉庫 查看當前可動用量。",
    });
  if (reason === "listing_insert_failed")
    return buildErrorContainer({
      title: "❌ 上架失敗",
      body: "倉庫已自動回滾，請稍後再試。",
    });
  return buildErrorContainer({ title: "❌ 寄售失敗", body: `原因：${reason}` });
};

const buildConsignSuccessContainer = ({
  userId,
  club,
  itemDefArg,
  listing,
}: {
  userId: string;
  club: GuildClub;
  itemDefArg: WarehouseItem;
  listing: GuildSellListing;
}) => {
  const expiresEpoch = Math.floor(new Date(listing.expires_at).getTime() / 1000);
  const container = new ContainerBuilder()
    .setAccentColor(COLOR_SUCCESS)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# ✅ 已上架到市集：${itemDefArg.emoji} ${itemDefArg.name} ×${listing.qty}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `🏰 ${club.name}　編號 **#${listing.listing_id}**\n` +
          `售價 **${listing.price.toLocaleString()}** ${COIN_EMOJI}（成交後全額進公會金庫）\n` +
          `截止 <t:${expiresEpoch}:R>，過期未售出物資自動退回倉庫`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# 由 <@${userId}> 上架。需要下架請到 /市集 我的攤位。`
      )
    );

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId("market_view_browse")
      .setLabel("查看市集")
      .setEmoji("🏪")
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId("market_view_mystall")
      .setLabel("我的攤位")
      .setEmoji("📋")
      .setStyle(ButtonStyle.Secondary)
  );
  container.addActionRowComponents(row);
  return container;
};

const buildLargeDepositAnnouncement = ({
  userId,
  club,
  itemDefArg,
  deposited,
  marketValueAmount,
}: {
  userId: string;
  club: GuildClub;
  itemDefArg: WarehouseItem;
  deposited: number;
  marketValueAmount: number;
}) =>
  new ContainerBuilder()
    .setAccentColor(COLOR_GOLD)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# 🎁 大額捐贈！<@${userId}> 存入 ${itemDefArg.emoji} ${itemDefArg.name} ×${deposited}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `「${club.name}」倉庫獲得市價 ${marketValueAmount.toLocaleString()} ${COIN_EMOJI} 的物資`
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# 1 小時後解鎖供會員取用。`)
    );

const buildWarehouseSummaryBlock = ({
  totalValue,
  netFlow7d,
  lastActivityAt,
}: WarehouseSummary) => {
  const lines = [
    `**📦 倉庫**　總價值 ≈ ${totalValue.toLocaleString()} ${COIN_EMOJI}`,
  ];
  if (lastActivityAt) {
    lines.push(`-# 最近活動：<t:${Math.floor(new Date(lastActivityAt).getTime() / 1000)}:R>`);
  }
  if (netFlow7d != null) {
    const sign = netFlow7d >= 0 ? "+" : "";
    lines.push(`-# 近 7 天淨流入：${sign}${netFlow7d.toLocaleString()} 幣`);
  }
  return new TextDisplayBuilder().setContent(lines.join("\n"));
};

export {
  buildWarehouseContainer,
  buildDepositSuccessContainer,
  buildWithdrawSuccessContainer,
  buildErrorContainer,
  buildLogContainer,
  buildSettingsModal,
  buildSettingsUpdatedContainer,
  buildLargeDepositAnnouncement,
  buildWarehouseSummaryBlock,
  buildTakeModal,
  buildConsignSuccessContainer,
  buildConsignErrorContainer,
  buildConsignModal,
  buildPerTakeMaxPickerContainer,
  buildPerTakeMaxModal,
  buildPerTakeMaxUpdatedContainer,
  PTM_GROUPS,
  itemsInPtmGroup,
  SETTINGS_MODAL_PREFIX,
  TAKE_MODAL_PREFIX,
  CONSIGN_MODAL_PREFIX,
  PTM_MODAL_PREFIX,
  SETTING_LABEL,
};

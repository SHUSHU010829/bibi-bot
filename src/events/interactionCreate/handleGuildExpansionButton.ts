// 公會擴張系統按鈕處理器：熔爐 / 精煉站 / 公會建築
//
// customId 命名（dispatch prefix 用 _，欄位分隔用 |，因為 guild_club_id /
// recipeKey 等本身含 _，無法用 _ 安全分割）：
//   gcx_forge_pick|<viewerId>|<guildClubId>                       — Select 選配方 → 顯示數量面板
//   gcx_forge_make|<viewerId>|<guildClubId>|<recipeKey>|<qty>     — 確認製造
//   gcx_forge_up|<viewerId>|<guildClubId>                         — 升級熔爐
//   gcx_refinery_up|<viewerId>|<guildClubId>                      — 升級精煉站
//   gcx_forge_back|<guildClubId>                                  — 回熔爐主面板
//   gcx_bld_pick|<viewerId>|<guildClubId>                         — Select 選建築 → 顯示確認
//   gcx_bld_confirm|<viewerId>|<guildClubId>|<kind>               — 確認升級建築
//   gcx_bld_cancel|<viewerId>                                     — 取消
//   gcx_bld_back|<guildClubId>                                    — 回建築主面板

import { MessageFlags } from "discord.js";
import { deferUpdateSafe } from "../../utils/safeAck";

import * as guildClubService from "../../features/guildClub/guildClubService";
import * as forgeService from "../../features/guildClub/forgeService";
import * as buildingService from "../../features/guildClub/buildingService";
import * as banquetService from "../../features/guildClub/banquetService";
import * as warehouseService from "../../features/guildClub/warehouse/warehouseService";
import * as expansionView from "../../features/guildClub/expansionView";
import * as guildClubAnnouncer from "../../features/guildClub/guildClubAnnouncer";
import { guildForge } from "../../config";
import { errMessage, errStack } from "../../utils/errorInfo";
import type { ButtonInteraction, Client, StringSelectMenuInteraction } from "discord.js";


import type { LooseResult } from "../../types/serviceResult";
import type { ContainerBuilder } from "discord.js";
import type { WithId } from "mongodb";
import type { GuildClub } from "../../types/db/guildClub";
import logger = require("../../utils/logger");
// 失敗訊息的參數一律從 service 的回傳推
// 熔爐的錯誤訊息同時服務「打造 / 升熔爐 / 升精煉」三支
type ForgeResults =
  | Awaited<ReturnType<typeof forgeService.craft>>
  | Awaited<ReturnType<typeof forgeService.upgradeForge>>
  | Awaited<ReturnType<typeof forgeService.upgradeRefinery>>;
type ForgeFail = LooseResult<Extract<ForgeResults, { ok: false }>>;
type BuildingFail = LooseResult<Extract<Awaited<ReturnType<typeof buildingService.upgradeBuilding>>, { ok: false }>>;
type BanquetFail = LooseResult<Extract<Awaited<ReturnType<typeof banquetService.startBanquet>>, { ok: false }>>;

// 這支 handler 同時吃多種互動；isBtn / isSelect 之類的旗標在函式開頭就算好，
// TS 沒辦法在使用處跟著窄化，所以 values / fields / showModal 維持 as 轉型。
const splitId = (id: string) => id.split("|");

const replyEphem = (interaction: ButtonInteraction | StringSelectMenuInteraction, c: ContainerBuilder) =>
  interaction.reply({
    components: [c],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  });

const updateMsg = (interaction: ButtonInteraction | StringSelectMenuInteraction, c: ContainerBuilder) =>
  interaction.deferred || interaction.replied
    ? interaction.editReply({ components: [c], flags: MessageFlags.IsComponentsV2 })
    : interaction.update({ components: [c], flags: MessageFlags.IsComponentsV2 });

const verifyViewer = (interaction: ButtonInteraction | StringSelectMenuInteraction, viewerId: string) => {
  if (interaction.user.id !== viewerId) {
    return interaction
      .reply({ content: "這不是你的面板。", flags: MessageFlags.Ephemeral })
      .catch(() => {});
  }
  return null;
};

async function loadClub(client: Client, guildClubId: string) {
  return await guildClubService.getClubById(client, guildClubId).catch(() => null);
}

async function loadMembership(client: Client, userId: string, guildId: string) {
  return await guildClubService.getMembership(client, userId, guildId).catch(() => null);
}

async function renderForgePanel(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction, club: WithId<GuildClub>) {
  const warehouseRows = await warehouseService
    .getInventory(client, club.guild_club_id)
    .catch(() => []);
  const m = await loadMembership(client, interaction.user.id, interaction.guildId as string);
  const isManager = !!(m && guildClubService.isManager(m.role) && m.guild_club_id === club.guild_club_id);
  return expansionView.buildForgePanel({
    viewerId: interaction.user.id,
    club,
    warehouseRows,
    isManager,
  });
}

async function renderBuildingsPanel(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction, club: WithId<GuildClub>) {
  const warehouseRows = await warehouseService
    .getInventory(client, club.guild_club_id)
    .catch(() => []);
  const m = await loadMembership(client, interaction.user.id, interaction.guildId as string);
  const isManager = !!(m && guildClubService.isManager(m.role) && m.guild_club_id === club.guild_club_id);
  return expansionView.buildBuildingsPanel({
    viewerId: interaction.user.id,
    club,
    warehouseRows,
    isManager,
  });
}

async function handleForgePick(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_forge_pick|<viewerId>|<guildClubId>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const guildClubId = parts[2];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const recipeKey = (interaction as StringSelectMenuInteraction).values?.[0];
  const club = await loadClub(client, guildClubId);
  if (!club || !recipeKey)
    return updateMsg(interaction, expansionView.buildSimpleError({ title: "❌ 找不到資料", body: "公會或配方不存在。" }));

  const refineryLv = guildClubService.refineryLevelOf(club);
  const inputs = forgeService.getEffectiveInputs(recipeKey, refineryLv);
  // recipeKey 不在配方表裡時 getEffectiveInputs 回 null（原本會讓 Object.entries 丟錯）
  if (!inputs)
    return updateMsg(interaction, expansionView.buildSimpleError({ title: "❌ 找不到資料", body: "公會或配方不存在。" }));

  let maxQty = Infinity;
  for (const [k, v] of Object.entries(inputs)) {
    const row = await client.guildClubWarehouseCollection
      .findOne({ guild_club_id: club.guild_club_id, item_id: k })
      .catch(() => null);
    const avail = row?.available_qty || 0;
    maxQty = Math.min(maxQty, Math.floor(avail / v));
  }
  if (!Number.isFinite(maxQty)) maxQty = 0;

  return updateMsg(
    interaction,
    expansionView.buildForgeQtyPanel({
      viewerId,
      club,
      recipeKey,
      maxQty,
    })
  );
}

async function handleForgeMake(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_forge_make|<viewerId>|<guildClubId>|<recipeKey>|<qty>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const recipeKey = parts[3];
  const qty = parseInt(parts[4], 10);
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const result = await forgeService.craft(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    recipeKey,
    qty,
  });

  if (!result.ok) {
    return updateMsg(interaction, forgeErrorView(result));
  }

  return updateMsg(
    interaction,
    expansionView.buildForgeSuccess({
      club: result.club,
      recipe: result.recipe,
      qty: result.qty,
      outputQty: result.outputQty,
      inputsUsed: result.inputsUsed,
      discountPct: result.discountPct,
    })
  );
}

async function handleForgeUpgrade(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_forge_up|<viewerId>|<guildClubId>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const result = await forgeService.upgradeForge(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  if (!result.ok) return updateMsg(interaction, forgeErrorView(result));

  return updateMsg(
    interaction,
    expansionView.buildForgeUpgradeSuccess({
      club: result.club,
      target: "forge",
      fromLevel: result.fromLevel,
      toLevel: result.toLevel,
    })
  );
}

async function handleRefineryUpgrade(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_refinery_up|<viewerId>|<guildClubId>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const result = await forgeService.upgradeRefinery(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
  });
  if (!result.ok) return updateMsg(interaction, forgeErrorView(result));

  return updateMsg(
    interaction,
    expansionView.buildForgeUpgradeSuccess({
      club: result.club,
      target: "refinery",
      fromLevel: result.fromLevel,
      toLevel: result.toLevel,
    })
  );
}

async function handleForgeBack(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_forge_back|<guildClubId>
  if (!(await deferUpdateSafe(interaction))) return;

  const parts = splitId(interaction.customId);
  const guildClubId = parts[1];
  const club = await loadClub(client, guildClubId);
  if (!club) return;
  return updateMsg(interaction, await renderForgePanel(client, interaction, club));
}

async function handleBldPick(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_bld_pick|<viewerId>|<guildClubId>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const guildClubId = parts[2];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const kind = (interaction as StringSelectMenuInteraction).values?.[0];
  const club = await loadClub(client, guildClubId);
  if (!club || !kind) return;
  const buildings = guildClubService.buildingsOf(club);
  const lv = buildings[kind as keyof typeof buildings] || 0;
  const next = buildingService.nextLevelRow(kind, lv);
  if (!next) return;
  return updateMsg(
    interaction,
    expansionView.buildBuildingConfirmPanel({
      viewerId,
      club,
      kind,
      next: next.level,
      cost: next.cost,
    })
  );
}

async function handleBldConfirm(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_bld_confirm|<viewerId>|<guildClubId>|<kind>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const kind = parts[3];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const result = await buildingService.upgradeBuilding(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    kind,
  });
  if (!result.ok) return updateMsg(interaction, buildingErrorView(result));

  return updateMsg(
    interaction,
    expansionView.buildBuildingUpgradeSuccess({
      club: result.club,
      kind: result.kind,
      fromLevel: result.fromLevel,
      toLevel: result.toLevel,
    })
  );
}

async function handleBldCancel(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // 從 customId 解析不到 guildClubId 時，找成員資料
  if (!(await deferUpdateSafe(interaction))) return;

  const m = await loadMembership(client, interaction.user.id, interaction.guildId as string);
  if (!m) return;
  const club = await loadClub(client, m.guild_club_id);
  if (!club) return;
  return updateMsg(interaction, await renderBuildingsPanel(client, interaction, club));
}

async function handleBldBack(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_bld_back|<guildClubId>
  if (!(await deferUpdateSafe(interaction))) return;

  const parts = splitId(interaction.customId);
  const guildClubId = parts[1];
  const club = await loadClub(client, guildClubId);
  if (!club) return;
  return updateMsg(interaction, await renderBuildingsPanel(client, interaction, club));
}

// ───────── 公會宴會 ─────────

async function handleBanquetOpen(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_banquet_open|<viewerId>|<guildClubId>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const guildClubId = parts[2];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const club = await loadClub(client, guildClubId);
  if (!club) return;
  const warehouseRows = await warehouseService
    .getInventory(client, club.guild_club_id)
    .catch(() => []);
  return updateMsg(
    interaction,
    expansionView.buildBanquetMenuPanel({ viewerId, club, warehouseRows })
  );
}

async function handleBanquetPick(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_banquet_pick|<viewerId>|<guildClubId>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const guildClubId = parts[2];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const menuId = (interaction as StringSelectMenuInteraction).values?.[0];
  const club = await loadClub(client, guildClubId);
  if (!club || !menuId) return;
  const menu = banquetService.menuDef(menuId);
  if (!menu)
    return updateMsg(
      interaction,
      expansionView.buildSimpleError({
        title: "❌ 菜色不存在",
        body: "請重新選擇。",
      })
    );
  const warehouseRows = await warehouseService
    .getInventory(client, club.guild_club_id)
    .catch(() => []);
  return updateMsg(
    interaction,
    expansionView.buildBanquetConfirmPanel({
      viewerId,
      club,
      menuId,
      menu,
      warehouseRows,
    })
  );
}

async function handleBanquetConfirm(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  // gcx_banquet_confirm|<viewerId>|<guildClubId>|<menuId>
  const parts = splitId(interaction.customId);
  const viewerId = parts[1];
  const menuId = parts[3];
  const blocked = verifyViewer(interaction, viewerId);
  if (blocked) return blocked;

  if (!(await deferUpdateSafe(interaction))) return;

  const result = await banquetService.startBanquet(client, {
    userId: interaction.user.id,
    guildId: interaction.guildId as string,
    menuId,
  });
  if (!result.ok) return updateMsg(interaction, banquetErrorView(result));

  guildClubAnnouncer
    .announceBanquetStart(client, {
      club: result.club,
      menu: result.menu,
      banquet: result.banquet,
      starterTag: interaction.user.tag || `<@${interaction.user.id}>`,
    })
    .catch(() => {});

  return updateMsg(
    interaction,
    expansionView.buildBanquetSuccessPanel({
      club: result.club,
      menu: result.menu,
      banquet: result.banquet,
    })
  );
}

// ───────── 錯誤訊息 ─────────

function forgeErrorView(result: ForgeFail) {
  const { guildWarehouse } = require("../../config");
  const itemName = (id: string) => guildWarehouse?.items?.[id]?.name || id;
  if (result.reason === "disabled")
    return expansionView.buildSimpleError({
      title: "🔧 熔爐功能未啟用",
      body: "目前管理員未開啟熔爐 / 精煉站。",
    });
  if (result.reason === "invalid_qty")
    return expansionView.buildSimpleError({
      title: "❌ 數量無效",
      body: "製造數量必須是正整數。",
    });
  if (result.reason === "not_in_club")
    return expansionView.buildSimpleError({
      title: "🏰 你還沒加入公會",
      body: "熔爐是公會專屬功能，請先 /公會 申請 或 /公會 建立。",
    });
  if (result.reason === "club_missing")
    return expansionView.buildSimpleError({
      title: "❌ 公會資料異常",
      body: "你所屬的公會已不存在，請聯絡管理員。",
    });
  if (result.reason === "unknown_recipe")
    return expansionView.buildSimpleError({
      title: "❌ 不明配方",
      body: "找不到這個熔爐配方。",
    });
  if (result.reason === "club_level_locked")
    return expansionView.buildSimpleError({
      title: "🔒 公會等級不足",
      body: `熔爐需要公會等級 ${result.need}，目前 Lv.${result.have}。`,
      hint: "用 /公會 捐款 累積金庫升等。",
    });
  if (result.reason === "forge_not_built")
    return expansionView.buildSimpleError({
      title: "🔥 熔爐尚未建造",
      body: "請會長 / 副會長先建造熔爐才能製造。",
    });
  if (result.reason === "recipe_locked")
    return expansionView.buildSimpleError({
      title: "🔒 配方未解鎖",
      body: `需熔爐 Lv.${result.needForgeLevel}，目前 Lv.${result.haveForgeLevel}。`,
      hint: "再升一級熔爐就會開放此配方。",
    });
  if (result.reason === "not_enough_in_warehouse")
    return expansionView.buildSimpleError({
      title: "❌ 公會倉庫材料不足",
      body: `${itemName(result.item_id)} 在製造過程中被其他成員領走，公會倉庫不夠扣。`,
      hint: "刷新熔爐畫面看實際剩餘量，再決定要做幾個。",
    });
  if (result.reason === "insufficient_inputs") {
    const lines = result.lacks
      .map((l) => {
        const { guildWarehouse } = require("../../config");
        const name = guildWarehouse.items[l.item_id]?.name || l.item_id;
        return `• ${name}：需要 ${l.need}，公會倉庫有 ${l.have}（缺 ${l.need - l.have}）`;
      })
      .join("\n");
    return expansionView.buildSimpleError({
      title: "❌ 公會倉庫材料不足",
      body: lines,
      hint: "用 /公會 存入 把成員背包的素材搬到公會倉庫。",
    });
  }
  if (result.reason === "capacity_exceeded") {
    const { guildWarehouse } = require("../../config");
    const name = guildWarehouse.items[result.item_id]?.name || result.item_id;
    return expansionView.buildSimpleError({
      title: "❌ 公會倉庫已滿",
      body: `${name} 目前 ${result.have}/${result.cap}，再加 ${result.add} 就超過。`,
      hint: "蓋倉庫擴建以提升容量。",
    });
  }
  if (result.reason === "max_level_reached")
    return expansionView.buildSimpleError({
      title: "🏆 已達最高等級",
      body: `目前 Lv.${result.current} 已是滿級。`,
    });
  if (result.reason === "insufficient_treasury")
    return expansionView.buildSimpleError({
      title: "❌ 公會資金不足",
      body: `需要 ${result.need.toLocaleString()}，目前 ${result.have.toLocaleString()}（差 ${(result.need - result.have).toLocaleString()}）。`,
      hint: "用 /公會 捐款 累積金庫。",
    });
  if (result.reason === "not_manager")
    return expansionView.buildSimpleError({
      title: "❌ 權限不足",
      body: "只有會長 / 副會長能升級熔爐 / 精煉站。",
    });
  if (result.reason === "insufficient_materials") {
    const meta = guildWarehouse?.items?.[result.item_id];
    const name = meta ? `${meta.emoji || ""} ${meta.name}`.trim() : result.item_id;
    return expansionView.buildSimpleError({
      title: "❌ 公會倉庫材料不足",
      body:
        `需要 **${name}** ×${result.need}，倉庫只有 ${result.have}` +
        `（差 ${result.need - result.have}）。`,
      hint: "會員可用 /公會 倉庫 存入材料。",
    });
  }
  if (result.reason === "race_lost")
    return expansionView.buildSimpleError({
      title: "⏳ 操作衝突",
      body: "別的會員剛剛動了金庫，請再點一次。",
    });
  return expansionView.buildSimpleError({
    title: "❌ 操作失敗",
    body: "這次操作沒有成功，請再試一次。",
    hint: "若持續發生請呼叫舒舒",
  });
}

function buildingErrorView(result: BuildingFail) {
  if (result.reason === "disabled")
    return expansionView.buildSimpleError({
      title: "🔧 公會建築未啟用",
      body: "目前管理員未開啟此功能。",
    });
  if (result.reason === "not_in_club")
    return expansionView.buildSimpleError({
      title: "🏰 你還沒加入公會",
      body: "公會建築是公會專屬功能，請先 /公會 申請 或 /公會 建立。",
    });
  if (result.reason === "unknown_kind")
    return expansionView.buildSimpleError({
      title: "❌ 不明建築",
      body: "找不到這個建築類型。",
    });
  if (result.reason === "club_missing")
    return expansionView.buildSimpleError({
      title: "❌ 公會資料異常",
      body: "你所屬的公會已不存在，請聯絡管理員。",
    });
  if (result.reason === "not_manager")
    return expansionView.buildSimpleError({
      title: "❌ 權限不足",
      body: "只有會長 / 副會長能升級公會建築。",
    });
  if (result.reason === "club_level_locked")
    return expansionView.buildSimpleError({
      title: "🔒 公會等級不足",
      body: `公會建築需要公會 Lv.${result.need}，目前 Lv.${result.have}。`,
    });
  if (result.reason === "max_level_reached")
    return expansionView.buildSimpleError({
      title: "🏆 已達最高等級",
      body: `目前 Lv.${result.current} 已是滿級。`,
    });
  if (result.reason === "insufficient_resources") {
    const { guildWarehouse } = require("../../config");
    const lines = result.lacks
      .map((l) => {
        if (l.resource === "coins")
          return `• 公會資金：需要 ${l.need.toLocaleString()}，目前 ${l.have.toLocaleString()}（缺 ${(l.need - l.have).toLocaleString()}）`;
        const name = guildWarehouse.items[l.resource]?.name || l.resource;
        return `• ${name}：需要 ${l.need}，倉庫有 ${l.have}（缺 ${l.need - l.have}）`;
      })
      .join("\n");
    return expansionView.buildSimpleError({
      title: "❌ 升級條件不足",
      body: lines,
      hint: "熔爐製造建材 / 鋼錠、捐款累積資金，再回來升級。",
    });
  }
  if (result.reason === "race_lost" || result.reason === "race_lost_club")
    return expansionView.buildSimpleError({
      title: "⏳ 操作衝突",
      body: "別人剛剛動了倉庫 / 金庫，請再點一次。",
    });
  // 上面已窮舉所有 reason，這條只是防衛（service 新增 reason 時才會走到）
  return expansionView.buildSimpleError({
    title: "❌ 升級失敗",
    body: `原因：${(result as { reason: string }).reason}`,
  });
}

function banquetErrorView(result: BanquetFail) {
  const { guildWarehouse } = require("../../config");
  const itemName = (id: string) => guildWarehouse?.items?.[id]?.name || id;
  if (result.reason === "disabled")
    return expansionView.buildSimpleError({
      title: "🍽️ 宴會功能未啟用",
      body: "目前管理員未開啟公會宴會。",
    });
  if (result.reason === "not_in_club")
    return expansionView.buildSimpleError({
      title: "🏰 你還沒加入公會",
      body: "宴會是公會專屬功能。",
    });
  if (result.reason === "not_manager")
    return expansionView.buildSimpleError({
      title: "🔒 沒有權限",
      body: "宴會須由會長 / 副會長召集。",
    });
  if (result.reason === "farm_kitchen_locked")
    return expansionView.buildSimpleError({
      title: "🔒 農膳坊尚未滿級",
      body: `召集宴會須農膳坊 Lv.${result.need}（目前 Lv.${result.have}）。`,
      hint: "持續累積建材 + 鋼錠來升級農膳坊。",
    });
  if (result.reason === "banquet_active")
    return expansionView.buildSimpleError({
      title: "🍽️ 已有宴會進行中",
      body: `本場結束 <t:${Math.floor(result.expiresAt / 1000)}:R>`,
      hint: "席終後即可再召集下一場。",
    });
  if (result.reason === "cooldown")
    return expansionView.buildSimpleError({
      title: "⏳ 宴會冷卻中",
      body: `下一次可於 <t:${Math.floor(result.readyAt / 1000)}:R> 召集`,
    });
  if (result.reason === "insufficient_materials") {
    const lines = result.lacks
      .map(
        (l) =>
          `• ${itemName(l.itemId)}：需要 ${l.need}，倉庫有 ${l.have}（缺 ${l.need - l.have}）`
      )
      .join("\n");
    return expansionView.buildSimpleError({
      title: "❌ 倉庫材料不足",
      body: lines,
      hint: "成員多繳一點材料到公會倉庫，再回來召集。",
    });
  }
  if (result.reason === "race_lost" || result.reason === "race_lost_materials")
    return expansionView.buildSimpleError({
      title: "⏳ 操作衝突",
      body: "別人剛剛同時召集 / 動了倉庫，請再點一次。",
    });
  return expansionView.buildSimpleError({
    title: "❌ 召集失敗",
    body: `原因：${result.reason}`,
  });
}

async function handleGuildExpansionButton(client: Client, interaction: ButtonInteraction | StringSelectMenuInteraction) {
  const id = interaction.customId || "";
  if (!id.startsWith("gcx_")) return;

  // dispatch 用 prefix（| 之前的部分）；舊版用 _ 分隔的歷史按鈕也兼容
  const prefix = id.split("|")[0];

  try {
    // 一律 await：直接 return promise 的話 rejection 會跳過下面的 catch，
    // 玩家看到的就是「按了完全沒反應」而不是錯誤訊息。
    if (interaction.isStringSelectMenu?.()) {
      if (prefix === "gcx_forge_pick") return await handleForgePick(client, interaction);
      if (prefix === "gcx_bld_pick") return await handleBldPick(client, interaction);
      if (prefix === "gcx_banquet_pick") return await handleBanquetPick(client, interaction);
    }
    if (!interaction.isButton()) return;

    if (prefix === "gcx_forge_make") return await handleForgeMake(client, interaction);
    if (prefix === "gcx_forge_up") return await handleForgeUpgrade(client, interaction);
    if (prefix === "gcx_refinery_up") return await handleRefineryUpgrade(client, interaction);
    if (prefix === "gcx_forge_back") return await handleForgeBack(client, interaction);
    if (prefix === "gcx_bld_confirm") return await handleBldConfirm(client, interaction);
    if (prefix === "gcx_bld_cancel") return await handleBldCancel(client, interaction);
    if (prefix === "gcx_bld_back") return await handleBldBack(client, interaction);
    if (prefix === "gcx_banquet_open") return await handleBanquetOpen(client, interaction);
    if (prefix === "gcx_banquet_confirm") return await handleBanquetConfirm(client, interaction);
  } catch (e) {
    logger.error(`[GUILD_EXPANSION] ${id} 失敗：${errStack(e) || errMessage(e)}`);
    try {
      const view = expansionView.buildSimpleError({
        title: "❌ 操作出錯",
        body: "出了點狀況，請稍後再試。",
      });
      if (interaction.deferred || interaction.replied)
        await interaction.editReply({ components: [view], flags: MessageFlags.IsComponentsV2 });
      else
        await interaction.reply({
          components: [view],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        });
    } catch (_) {}
  }
}

// 派發表用：這支 handler 認的 customId 前綴（見 handlers/interactionRouter.ts）。
// 跟上面 gate 的判斷是同一組，改 gate 一定要一起改這裡；漏了的話
// handlers/interactionRouter.coverage.test.ts 會因為「沒有人接這個 customId」而失敗。
const customIdPrefixes = ["gcx_"] as const;

export = Object.assign(handleGuildExpansionButton, { customIdPrefixes });

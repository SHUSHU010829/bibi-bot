// 全體開放後，舊的冷卻玩法（指令與按鈕）一律導向 /鎮。
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder } from "discord.js";
import { isTownLive } from "./access";
import { TOWN_COLOR, text } from "./uiCommon";

export const REPLACED_COMMANDS = ["挖礦", "釣魚", "地下城", "打工", "深挖"];

export const REPLACED_PREFIXES = [
  "mine_again_",
  "mine_cd_use_ticket_",
  "mine_batch_",
  "fish_again_",
  "fish_cd_use_ticket_",
  "fish_batch_",
  "fish_toolfix_",
  "fish_loc_change_",
  "fish_bait_auto_",
  "dungeon_continue_",
  "raid_panel_",
  "raid_enter_",
  "raid_again_",
  "raid_force_",
  "raid_boss_",
  "raid_prep_",
  "raid_choice_",
  "raid_heal_",
  "raid_stamina_pick_",
  "raid_use_stamina_",
  "workpick_",
  "deepmine_again_",
  "batch_activate_pass_",
  "mining_use_stamina_potion_",
  "cdnotify_",
];

export const isReplacedCommand = (name: string): boolean => isTownLive() && REPLACED_COMMANDS.includes(name);

export const isReplacedComponent = (customId: string): boolean =>
  isTownLive() && REPLACED_PREFIXES.some((p) => customId.startsWith(p));

export function buildRedirect(userId: string): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(TOWN_COLOR)
    .addTextDisplayComponents(
      text("### 🏘️ 這個玩法搬到逼逼鎮了\n挖礦、釣魚、地下城和打工現在都是「出勤」，花行動力、不用等冷卻。"),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`town_${userId}_home`).setLabel("打開 /鎮").setStyle(ButtonStyle.Primary),
      ),
    );
}

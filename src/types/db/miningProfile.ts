// MiningProfiles：挖礦 / 釣魚 / 農場 / 地下城共用的玩家主檔（全專案最熱的 collection）。
//
// 兩層型別（見 docs/TYPESCRIPT_MIGRATION_PLAN.md §6.1 的決定）：
//   MiningProfileDoc — DB 裡實際長的樣子。舊文件可能缺欄位，所以欄位是 optional，
//                      給 client.miningProfilesCollection 的 filter / update 用。
//   MiningProfile    — getOrCreate() 回傳的樣子。features/mining/miningProfile.js 的
//                      normalize() 會把缺的欄位全部補齊，所以這一層欄位是必填，
//                      業務邏輯拿到的就是這個，不用到處 ?. 。
//
// 欄位名一律照 DB 原樣（此 collection 為 snake_case，少數 createdAt / updatedAt 例外）。
// 絕不在型別層做 camelCase 映射：$set 的 key 必須字面對應 DB。

/** 次數型 buff 的 FIFO 隊列單元 */
export interface FoodBuffCharge {
  value: number;
  uses: number;
}

/**
 * 食物 buff 的效果類型。來源是 config/fishing.json 的 recipes[].buff.type / coalBuff.type，
 * 讀取端是 features/fishing/cookService 的各支 getFoodXxxBonus。
 */
export type FoodBuffType =
  | "work_income"
  | "dungeon_atk"
  | "dungeon_def"
  | "dungeon_hp_max"
  | "mine_luck"
  | "all_boost"
  | "fish_fortune"
  | "fish_haste"
  | "farm_yield";

/** active_food_buffs 的單筆（契約見 features/fishing/cookService.ts 檔頭註解） */
export interface ActiveFoodBuff {
  type: FoodBuffType;
  value: number;
  /** ms timestamp；null = 不過期（依 uses_left） */
  expires_at: number | null;
  /** null = 依時間計算；>0 = 剩餘使用次數 */
  uses_left: number | null;
  /** 只有次數型才有 */
  charges?: FoodBuffCharge[];
  /** 套用當下那份食物的食譜（顯示用，舊資料沒有） */
  recipeId?: string;
  /** 套用的是煤炭烤製版（顯示用，舊資料沒有） */
  useCoal?: boolean;
}

/** food_bag 的單筆（烤好的一份食物） */
export interface FoodBagItem {
  id: string;
  recipeId: string;
  cookedAt: number;
  useCoal: boolean;
}

/** 單一地城的樓層解鎖狀態 */
export interface FloorUnlock {
  max_floor: number;
  /** 樓層 → 通關次數 */
  clears: Record<string, number>;
  mini_boss_claimed_clears: number;
}

export type DungeonKey = "mine" | "ruins" | "ice";

/**
 * 自動喝藥水的偏好。smallest / largest 是「挑哪一瓶」的策略，其餘三個是指定階級。
 * 合法值的執行期清單在 features/dungeon/battleEngine 的 POTION_TIER_PREFS（只能有一份），
 * normalize() 與 setAutoPotionPref() 都用那一份驗證，所以讀取端拿到的一定是這五個之一。
 */
export type AutoPotionTierPref = "smallest" | "largest" | "small" | "medium" | "large";

/** 會佔用背包容量的礦石（= features/mining/miningProfile.js 的 ORE_KEYS） */
export type OreKey = "stone" | "coal" | "iron" | "gold" | "diamond" | "magic_crystal";

/**
 * 修理工具等級。defaultProfile 的 repair_tools 只建了前 6 種，但 craft.repairTools
 * 另有 magic，且 craftService 是用 `repair_tools.${tier}` 動態 $inc，所以魔晶工具
 * 會以新欄位的形式長出來——型別要涵蓋它，否則讀取端會以為這個 key 不存在。
 */
export type RepairToolKey =
  | "iron"
  | "steel"
  | "gold"
  | "mythril"
  | "diamond"
  | "legendary"
  | "magic";

/** 魚種（config/fishing.json 的 fish 定義） */
export type FishKey = "small_fish" | "crucian" | "shark" | "octopus" | "lava_fish";

export type SeedKey = "seed_carrot" | "seed_corn" | "seed_strawberry" | "seed_black_rose";

export type VeggieKey = "carrot" | "corn" | "strawberry" | "black_rose";

export interface MiningProfile {
  userId: string;
  guildId: string;

  // 挖礦
  mine_cooldown_at: number;
  mine_count_total: number;
  craft_count_total: number;
  backpack_bonus_slots: number;
  /**
   * 背包。除了 OreKey 之外還會放素材（compost / monster_slime / moonlight_dew…），
   * 而容量計算（backpackUsed）只算 OreKey，所以這裡維持開放的 Record。
   */
  backpack: Record<string, number>;
  lifetime_ore: Record<string, number>;

  // 裝備：DB 只存原始 base，加成由讀取端換算（見 CLAUDE.md「加成一律動態換算」）
  pickaxe: string;
  pickaxe_durability: number | null;
  pickaxe_max_durability: number | null;
  pickaxe_max_durability_bonus: number;
  weapon: string;
  weapon_durability: number | null;
  weapon_max_durability: number | null;
  weapon_max_durability_bonus: number;
  shield: string | null;
  shield_durability: number | null;
  shield_max_durability: number | null;
  shield_max_durability_bonus: number;
  fishing_rod: string;
  rod_durability: number | null;
  rod_max_durability: number | null;
  rod_max_durability_bonus: number;

  // 抖內 luck buff：只有抖內過的玩家才有這兩個欄位（grantDonationPerks 寫入、
  // normalize 不補），所以即使在「已補齊」這一層也是 optional。
  donation_luck_bonus?: number;
  /** null = 永久；Date = 到期時間 */
  donation_luck_expires_at?: Date | null;

  // 消耗品
  luck_potion_uses: number;
  whetstone_inferior_count: number;
  repair_tools: Record<Exclude<RepairToolKey, "magic">, number> & { magic?: number };
  stamina_potion_count: number;
  stamina_potion_medium_count: number;
  stamina_potion_large_count: number;
  hp_potion_small: number;
  hp_potion_medium: number;
  hp_potion_large: number;
  sealing_ammo_count: number;
  advanced_trap_uses: number;
  basic_trap_uses: number;
  /** 農場陷阱關閉自動使用；沒有值就是開 */
  farm_trap_off?: boolean;
  /** 陷阱逼幣的每日次數 */
  trap_pay_date?: string;
  trap_pay_count?: number;
  /** BOSS 戰鬥道具 key → 數量 */
  boss_items: Record<string, number>;

  // 冷卻票 / 免費次數 / 連續通行證
  cd_ticket_count: number;
  cd_ticket_used_date: string | null;
  cd_ticket_used_count: number;
  free_mine_used_date: string | null;
  free_mine_used_count: number;
  free_fish_used_date: string | null;
  free_fish_used_count: number;
  batch_pass_count: number;
  /** 開鎮搬遷收走舊道具時記下的應發補償，發完就移除 */
  town_payout?: {
    id: string;
    coins: number;
    supplies: number;
    bought: number;
    tickets: number;
    potions: Record<string, number>;
  };
  batch_pass_expires_at: number;

  /**
   * 限時活動兌換所的兌換次數：兌換項目 id → 已兌換次數。
   * defaultProfile 不建這個欄位，第一次兌換時才由 $inc 長出來。
   */
  event_exchange_counts?: Record<string, number>;

  // 釣魚
  fish_cooldown_at: number;
  fish_count_total: number;
  last_fish_location: string;
  fish_bag: Record<FishKey, number>;
  rare_bait: number;
  rare_bait_auto: boolean;
  broken_net_fragments: number;
  fishing_net_uses: number;
  broken_trap_fragments: number;

  // 料理
  active_food_buffs: ActiveFoodBuff[];
  food_bag: FoodBagItem[];

  // 農場
  seed_bag: Record<SeedKey, number>;
  veggie_bag: Record<VeggieKey, number>;
  farm_plot_count: number;
  farm_count_total: number;
  farm_harvest_total: number;
  neighbor_prank_count: number;
  weekly_champion_count: number;

  // 深層礦坑
  deep_stamina: number | null;
  deep_stamina_updated_at: number;
  deep_mine_count_total: number;
  pioneer_hammer: boolean;

  // 地下城
  hp_max: number;
  hp_current: number;
  hp_updated_at: number;
  def: number;
  stamina: number | null;
  stamina_updated_at: number;
  dungeon_count: number;
  dungeon_auto_potion: boolean;
  dungeon_auto_potion_tier: AutoPotionTierPref;
  /**
   * 自動喝「體力」藥水的偏好。只有 setAutoPotionPref 寫過的玩家才有這兩個欄位
   * （defaultProfile / normalize 都沒有建），所以是選填；讀取端一律當「沒開」處理。
   */
  dungeon_auto_stamina?: boolean;
  dungeon_auto_stamina_tier?: AutoPotionTierPref;
  floor_unlocks: Record<DungeonKey, FloorUnlock>;
  mini_boss_kills: Record<DungeonKey, number>;
  mini_boss_encounter_seq: Record<DungeonKey, number>;
  dragon_slayer_kills: number;
  /**
   * 魔王戰的「攻擊庫存」：地下城通關時累積，魔王在場時可超出基礎出刀上限多砍幾刀。
   * 只有累積過的人才有這個欄位（bossSummon 用 $inc 長出來），所以是選填。
   */
  boss_attack_charges?: number;
  /**
   * 斷劍榜（features/dungeon/swordBreakService）。兩個欄位 defaultProfile / normalize
   * 都沒有建，只有真的斷過劍 / 當過斷劍王的人才有，所以是選填。
   * active_undead_buff 一律 compute-on-read：只存 expires_at，加成值讀取時才換算。
   */
  legendary_sword_breaks?: number;
  active_undead_buff?: {
    /** ms timestamp；過了就自動失效，不靠排程清欄位 */
    expires_at: number;
    /** 奪冠的那個週視窗（顯示用，例「12/15–12/21」） */
    cycle?: string;
    granted_at?: number;
  } | null;

  // 藏寶圖 / 鑑定 / 贈禮
  treasure_map_fragments: number;
  treasure_maps: number;
  legendary_fragments: number;
  /**
   * 賭石的待處理狀態。synthetic = 碎石合成觸發（不扣背包石頭）、
   * quality 決定吃哪張產出表（normal / low / high），兩者都是後來才加的欄位，
   * 舊的 pending 文件沒有，所以是選填。
   */
  pending_appraisal: {
    qty: number;
    ts: number;
    synthetic?: boolean;
    quality?: "normal" | "low" | "high";
  } | null;
  gift_date: string | null;
  gift_count: number;

  createdAt: Date;
  updatedAt?: Date;
}

/** DB 層：舊文件可能缺任何欄位，只有 userId / guildId 保證存在 */
export type MiningProfileDoc = Partial<MiningProfile> & {
  userId: string;
  guildId: string;
};

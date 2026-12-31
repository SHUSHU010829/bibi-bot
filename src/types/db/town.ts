import type { CaravanOutcome } from "../../features/town/caravan/settlement";
import type { FoodBagItem } from "./miningProfile";
/** TownProfiles：逼逼鎮新版玩法的玩家狀態。唯一鍵是 (userId, guildId)。
 *  只存來源狀態；行動力上限與身分組加成一律讀取時換算（見 features/town）。 */
export interface TownProfileDoc {
  userId: string;
  guildId: string;
  /** 上次結算時的行動力。自然回復在讀取時補算。 */
  ap: number;
  /** 自然回復的起算點，epoch ms */
  ap_updated_at: number;
  /** 最後一次發放額外行動力的日期（yyyy-MM-dd） */
  ap_bonus_date: string | null;
  /** 當天已發放的額外行動力，白天才拿到身分時只補差額 */
  ap_bonus_granted: number;
  /** 樂觀鎖版本號 */
  rev: number;
  supply_count: number;
  supply_used_date: string | null;
  supply_used_count: number;
  /** 魔晶工具每天一次重擲第三段份量，記最後使用日 */
  reroll_dates?: { mine?: string; water?: string };
  /** 暗面身分只在選的那一週有效 */
  role?: TownRole;
  role_week?: string;
  /** 本週商隊利潤與護衛酬勞累計，用來套週上限 */
  caravan_week?: string;
  caravan_earned?: number;
  /** 本週各物品賣給系統的原價總額，算遞減用 */
  /** 本週已交鎮民委託的日期 */
  request_week?: string;
  request_days?: string[];
  /** 已領週目標獎勵的週次 */
  quest_claimed_week?: string;
  /** 挑戰出勤（不花行動力、不給物資），只留本週資料 */
  challenge?: ChallengeState;
  /** 開鎮搬遷跑過的時間，防止重複發放 */
  migrated_at?: Date;
  /** 第一次搬遷時判定的元老資格 */
  elder_due?: boolean;
  /** 已發過元老稱號 */
  migrated_elder?: boolean;
  /** 已入帳補給的補償編號，防止重複發放 */
  migration_paid?: string[];
  /** 搬遷時累計買過的通行證張數 */
  migrated_bought_passes?: number;
  /** 換週時留下上週最高分給週一結算用 */
  challenge_last?: { week: string; best: number };
  sold_week?: string;
  sold?: Record<string, number>;
  /** 目前的職業；各職業的經驗與天賦分開保留 */
  job?: JobKey;
  jobs?: Partial<Record<JobKey, JobRecord>>;
  /** 每週職業經驗上限用 */
  job_xp_week?: string;
  job_xp_earned?: number;
  /** 帶人加給的本週次數 */
  mentor_week?: string;
  mentor_count?: number;
  /** 遠征道具庫存 */
  gear?: Partial<Record<GearKey, number>>;
  craft_date?: string;
  craft_count?: number;
  /** 工匠「開刃」送的出勤加成剩餘趟數 */
  sharpen_trips?: number;
  /** 從沒玩過的人第一次出勤的時間；以前就玩過的人不寫 */
  first_sortie_at?: Date;
  comeback?: ComebackState;
  /** 鎮口怪事累計參加次數，新面孔加成時一次算兩次 */
  gate_count?: number;
  /** 當過幾次新面孔 */
  gate_new_face_count?: number;
  /** 最後一次計入 gate_count 的事件，防止重複計算 */
  gate_last?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ComebackPack = "friend" | "solo";
export type ComebackGift = "day2" | "day3" | "friend";

/** 歸鎮禮。只存來源，出勤日數從 SortieTrips 算。 */
export interface ComebackState {
  /** 回來後第一次遊玩的時間；還沒玩就是領取當下 */
  started_at: Date;
  claimed_at: Date;
  pack: ComebackPack;
  friend?: string;
  paid: ComebackGift[];
  announced?: boolean;
  guild_told?: boolean;
}

export type JobKey = "artisan" | "chef" | "adventurer" | "merchant";

export interface JobRecord {
  xp: number;
  talents: string[];
}

export type GearKey = "bento" | "fine" | "ration" | "kit" | "toolbox";

export interface ChallengeState {
  week: string;
  used: number;
  best: number;
  run: { score: number; depth: number; points: number; risk: number } | null;
}

export type SortieLocation = "mine" | "water" | "dungeon" | "work";

/** 這趟出勤暫時保管的收穫；收工（或失敗結算）時才真正入帳。 */
export interface SortieHaul {
  /** MiningProfiles 的欄位路徑 → 數量，例如 `backpack.iron`、`fish_bag.shark` */
  items: Record<string, number>;
  /** 金幣流水 source → 金額 */
  coins: Record<string, number>;
  xp: number;
  /** 一次採集一筆，結算時照舊寫進 MineLogs / FishLogs */
  ores: [string, number][];
  fishes: [string, number][];
  workShifts: number;
  battles: { won: boolean; floor: number; theme: string; isMiniBoss: boolean }[];
}

export interface SortieOffer {
  portions: number;
  /** config.town.sortie.risks 的索引；地城與打工沒有風險擲骰 */
  risk: number | null;
  /** 地城三連勝試算（0 到 1） */
  winRate?: number;
  /** 第三段可改挑戰 mini-BOSS 時的勝率 */
  bossWinRate?: number;
}

/** SortieTrips：一趟出勤。同一人同一伺服器最多一筆 open。 */
export interface SortieTripDoc {
  trip_id: string;
  userId: string;
  guildId: string;
  open: boolean;
  location: SortieLocation;
  /** 水域地點 / `主題:樓層` / 打工類型；礦坑是空字串 */
  option: string;
  day: string;
  /** 已完成的段數 */
  segment: number;
  offer: SortieOffer | null;
  haul: SortieHaul;
  /** 首趟加成、疲勞、熱區、危險區，出發當下決定 */
  mods: { yieldMult: number; hot: boolean; danger: boolean; notes: string[]; rareMult?: number; bossEase?: number };
  /** 上一段發生的事，面板顯示用 */
  lastReport: string[];
  outcome: "stop" | "done" | "fail" | "expired" | null;
  /** 樂觀鎖：每次動作先 +1 認領 */
  rev: number;
  claimed_at: number;
  created_at: Date;
  expires_at: Date;
  settled_at: Date | null;
}

export type CommissionKind = "repair" | "meal" | "bento" | "kit";

/** Commissions：玩家發的服務委託。酬金與手續費在發佈時先扣下來。 */
export interface CommissionDoc {
  commission_id: string;
  guildId: string;
  requesterId: string;
  kind: CommissionKind;
  /** 代修：裝備欄位（pickaxe / weapon / shield / rod）；便當：食譜 id；遠征道具：GearKey */
  target: string;
  /** 代修發佈當下的裝備 id，換裝備後這張單就作廢 */
  item_id: string | null;
  reward: number;
  fee: number;
  status: "open" | "settling" | "done" | "cancelled" | "expired";
  helperId: string | null;
  /** 以下四個用來在中斷後接續處理 */
  settling_at?: Date;
  taken?: { materials?: { path: string; qty: number }[]; food?: FoodBagItem; gear?: GearKey };
  delivered?: boolean;
  paid?: boolean;
  created_at: Date;
  expires_at: Date;
  settled_at: Date | null;
}

export type TownRole = "thief" | "constable" | "civilian";

export interface CaravanDoc {
  caravan_id: string;
  guildId: string;
  channelId: string;
  ownerId: string;
  cargo: number;
  fee: number;
  recruit: boolean;
  /** 行商「密運」：公告不顯示貨款 */
  hidden?: boolean;
  /** 行商：有護衛上路就退出發費 */
  fee_refundable?: boolean;
  /** 行商「厚酬」：護衛酬勞加成 */
  escort_bonus?: number;
  escorts: { userId: string; constable: boolean; deposit?: number }[];
  /** 劫匪名單到結算才公開 */
  raiders: { userId: string }[];
  status: "open" | "settling" | "done";
  week: string;
  created_at: Date;
  departs_at: Date;
  settled_at: Date | null;
  /** 結算後寫入 */
  raided?: boolean;
  settling_at?: Date;
  /** 結算要發的每一筆，發過的標 paid */
  payouts?: { userId: string; amount: number; paid: boolean }[];
  /** 公告用；中斷後補發完才貼得出結果 */
  summary?: {
    outcome: CaravanOutcome;
    ownerPay: number;
    escortPays: { userId: string; pay: number }[];
    raiderPays?: { userId: string; pay: number; capped: boolean }[];
  };
}

export type ExpeditionCondition = "calm" | "rocks" | "miasma" | "beasts" | "market" | "treasure";
export type ExpeditionTactic = "push" | "guard" | "scout" | "vault" | "safe" | "rescue";

export interface ExpeditionLeg {
  userId: string;
  tactic: ExpeditionTactic;
  won: boolean;
  floor: number;
  items: Record<string, number>;
  coins: number;
  /** 剋制路況的加給，整份歸接這一棒的人 */
  bonus: { items: Record<string, number>; coins: number };
  /** 打輸被扣掉的部分，「護送回城」可以救回 */
  /** 開路的加成，下一棒打贏才入帳 */
  held?: { items: Record<string, number>; coins: number };
  /** 這個人最深打不到遠征深度（帶人加給看這個，不看自選樓層） */
  junior?: boolean;
  lost: { items: Record<string, number>; coins: number };
  report: string[];
}

/** Expeditions：三棒接力。 */
export interface ExpeditionDoc {
  exp_id: string;
  guildId: string;
  channelId: string;
  leaderId: string;
  theme: string;
  depth: number;
  conditions: ExpeditionCondition[];
  /** 偵查或嚮導之後，全隊看得到所有路況 */
  revealed: boolean;
  legs: ExpeditionLeg[];
  status: "open" | "running" | "settling" | "done";
  running_by: string | null;
  /** 這一棒已經扣掉、還沒記成戰績的東西；放開認領時要退 */
  pending?: { ap: number; gear: GearKey[]; fee: number };
  /** 帶人加給名單，結算中斷重跑時沿用 */
  mentors?: string[];
  running_at: Date | null;
  last_leg_at: Date | null;
  created_at: Date;
  expires_at: Date;
  settled_at: Date | null;
  /** 結算要發的每一份，發過的標 paid */
  payouts?: { userId: string; items: Record<string, number>; coins: number; legs: number; paid: boolean }[];
}

/** GateEvents：鎮口怪事，一個伺服器一天最多一則。 */
export interface GateEventDoc {
  event_id: string;
  guildId: string;
  /** 開場日期（yyyy-MM-dd） */
  day: string;
  channelId: string;
  messageId: string | null;
  scene: string;
  status: "open" | "settling" | "done";
  /** userId → 選項索引或填的數字；公布前不對外顯示 */
  choices: Record<string, number>;
  created_at: Date;
  closes_at: Date;
  settled_at: Date | null;
  /** 結算後寫入 */
  payouts?: { userId: string; amount: number }[];
  new_faces?: string[];
  /** 結果已經貼到原訊息；沒有就由排程補貼 */
  published_at?: Date;
}

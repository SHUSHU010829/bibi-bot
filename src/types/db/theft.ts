// 盜賊系統的三個 collection：TheftProfiles / WantedList / TheftLogs。
//
// 欄位名一律照 DB 原樣（混用 camelCase 的 userId/guildId/updatedAt 與 snake_case 的
// 業務欄位），絕不在型別層做映射：$set 的 key 必須字面對應 DB。
//
// 惡名（notoriety）照 CLAUDE.md「存來源不存結果」：doc 只存原始值與結算基準日
// （notoriety / notoriety_as_of），衰退後的實際值由 theftProfile.effectiveNotoriety()
// 在讀取當下換算，所以 notoriety_effective 不是 DB 欄位，只掛在讀出來的物件上。

/** 一筆通緝的生命週期狀態 */
export type WantedStatus =
  /** 偷竊失手，正在玩逃亡小遊戲（尚未上榜、賞金未託管） */
  | "fleeing"
  /** 正式通緝中，賞金已託管 */
  | "wanted"
  /** 結算中的短暫鎖定（追捕 / 自首 / 到期的 compare-and-set） */
  | "resolving"
  /** 逃亡成功或躲過上限次追捕 → 脫罪 */
  | "escaped"
  /** 被獵人逮到 */
  | "caught"
  /** 自首洗白 */
  | "surrendered"
  /** 通緝時效到期 */
  | "expired";

/** TheftLogs 的事件種類 */
export type TheftLogType =
  /** 一次偷竊出手（success 區分得手 / 失手） */
  | "steal"
  /** 一次追捕出手 */
  | "hunt"
  /** 逃亡小遊戲的結局（success=true 為清白脫身） */
  | "flee"
  /** 報案後的強制決鬥 */
  | "revenge"
  /** 報案後選擇放過兇手 */
  | "forgive"
  /** 報案後花錢把兇手掛上通緝榜 */
  | "bounty";

/** 逃亡小遊戲的進行中狀態（只有 status === "fleeing" 時存在） */
export interface FleeState {
  /** 已逃距離，達 escapeRun.distanceToClear 就清白脫身 */
  distance: number;
  /** compare-and-set 用的一次性 token，防重複結算 */
  token: string;
  /** 逾時沒玩完就視同沒逃掉，由 sweepFleeingTimeouts 送上通緝榜 */
  expires_at: Date;
}

/** WantedList：一名玩家在一個 guild 的通緝紀錄（(userId, guildId) 唯一，狀態原地覆寫） */
export interface WantedDoc {
  userId: string;
  guildId: string;
  /** 每次重新上榜都換一個，寫進 grantCoins 的 meta 供對帳 */
  wanted_id: string;
  username?: string | null;
  status: WantedStatus;
  /** 託管中的賞金；fleeing 階段是「預計金額」，上榜時才真的從錢包扣 */
  bounty: number;
  /** 有值＝懸賞通緝（這筆賞金是報案人出的）：兇手不能自首，賞金也不退他 */
  funded_by?: string;
  /** 被害人 id（偷竊失風＝被偷的人；懸賞通緝＝出錢的報案人） */
  reason_target_id?: string;
  /** 上榜當下的惡名，用來算躲藏 CD 與自首鎖定期的老手優惠 */
  notoriety_at?: number;
  created_at?: Date;
  /** 正式上榜（status 轉 wanted）的時間，自首鎖定期由此起算 */
  wanted_at?: Date;
  expires_at?: Date;
  /** 追捕失敗後的躲藏冷卻（epoch ms；0 表示沒有） */
  hunt_cooldown_until?: number;
  /** 追捕失敗過的獵人，通緝期間不能再追同一人 */
  escaped_hunters?: string[];
  /** 躲過追捕的次數，達 hunt.escapeClearCount 就脫罪 */
  escape_count?: number;
  flee?: FleeState;
  caught_by?: string;
  caught_at?: Date;
  updated_at?: Date;
}

/** TheftProfiles：玩家的惡名、防身道具與統計（(userId, guildId) 唯一） */
export interface TheftProfileDoc {
  userId: string;
  guildId: string;
  /** 惡名原始值（未扣衰退） */
  notoriety: number;
  /** 衰退結算基準日（ISO date，台北時區） */
  notoriety_as_of?: string;
  lifetime_stolen: number;
  steal_success: number;
  steal_fail: number;
  hunt_success: number;
  defend_success: number;
  /** 看門狗存量（擋下一次偷竊消耗一隻） */
  watchdog_count: number;
  /** 保險箱到期時間（epoch ms；0 表示沒有） */
  safebox_expires_at: number;
  night_cloak_count: number;
  /** 釣魚執法陷阱存量：下一個偷他的人必定失風 */
  sting_count: number;
  /** 監守自盜「收編內應」給的下次報案免費額度 */
  free_report?: boolean;
  /** 自首後的假釋觀察期（epoch ms；期間不能再犯） */
  parole_until?: number;
  /** 近期自首的時間戳，用來算累犯遞增的保釋加碼 */
  surrender_history?: number[];
  last_steal_date?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/** TheftLogs：純紀錄（有 90 天 TTL），報案偵查與治安基金結算都靠它聚合 */
export interface TheftLogDoc {
  guildId: string;
  type: TheftLogType;
  /** 出手的人（小偷 / 獵人 / 報案人） */
  actor_id: string;
  /** 被出手的人；逃亡紀錄沒有對象 */
  target_id?: string;
  success: boolean;
  /** 偷到 / 領到的金額；放過與決鬥記 0 */
  amount: number;
  /** 偷竊得手時扣掉黑市抽成後實際入袋 */
  net?: number;
  /** 被看門狗擋下的那次出手 */
  watchdog?: boolean;
  /** 台北時區的 ISO date，供「今天幾次」查詢 */
  day: string;
  ts: Date;
}

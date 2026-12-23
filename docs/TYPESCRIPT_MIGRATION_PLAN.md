# TypeScript 漸進遷移計畫

> 本文 = 一次徹底的架構體檢 + 可執行的 JS → TS 遷移路線圖。
> 所有數字與「實測」結論都是在這個 repo 上真的跑過指令量出來的，不是估計值。
> 最後更新：2026-12-21

---

## 0. 結論摘要（先看這段）

| 項目 | 結論 |
|---|---|
| 可行性 | **可行，且本專案體質比想像中好**：零 ESM 混用、只有 4 條循環依賴、分層大致乾淨 |
| 規模 | 773 個 JS 檔 / 156,845 行（src），另有 56 個 JSON config |
| 實測基準 | 非 strict 模式 `tsc --checkJs` 全專案只有 **1,994 個錯誤**，其中 **445 個檔案（58%）本來就零錯誤** |
| strict 天花板 | 14,878 個錯誤，但其中 **10,119 個（68%）只是「參數沒寫型別」** —— 是逐檔轉換的自然產物，不是技術債 |
| 執行方式 | **編譯到 `dist/`（tsc build）**。Node 22 原生 type stripping 不可行（實測：extensionless `require` 不解析 `.ts`） |
| 最高 CP 值的第一步 | 寫 `src/types/client.d.ts` 做 discord.js 模組擴充 —— 一個檔案讓全專案 125 個 collection 立刻有型別 |
| 最大風險 | **零測試**（`npm test` 目前是 `exit 1`）。這是整個計畫裡唯一需要先補的前置工程 |
| 最大地雷 | 事件 / 按鈕 handler 轉 `.ts` 時若寫 `export default` 會**靜默失效**（loader 判斷 `typeof === "function"`）。必須用 `export =` |
| 建議節奏 | Phase 0–2 一週內可完成且零風險；Phase 3–6 以「一週 1–2 個功能模組」的速度推，不設截止日 |

---

## 1. 現況盤點

### 1.1 規模

| 層 | 檔案數 | 行數 | 備註 |
|---|---:|---:|---|
| `src/features` | 347 | 78,830 | 49 個功能子目錄，業務邏輯主體 |
| `src/events` | 191 | 33,701 | 其中 `interactionCreate/` 89 檔、`ready/` 78 檔 |
| `src/commands` | 111 | 28,042 | 27 個分類 |
| `src/utils` | 91 | 12,014 | 含 30+ 個 canvas/satori 繪圖產生器 |
| `src/httpServer` | 16 | 2,609 | 對 bibi-website 的 REST API |
| `src/constants` / `src/services` / `src/scripts` / `src/tool` / `src/handlers` / `src/config` | 13 | 1,511 | |
| `scripts/`（維運腳本） | 8 | — | 一次性 migration |
| **合計（src）** | **773** | **156,845** | |

### 1.2 模組系統（好消息）

- **100% CommonJS**，零 `import` / `export` 語句 → 不存在 CJS/ESM 混用地獄。
- 相對 `require` 共 2,482 處，其中 **只有 3 處帶 `.js` 副檔名** → 幾乎全是 extensionless（這點決定了執行方式，見 §4.1）。
- 52 處靜態 `require("*.json")`，3 處動態 `require(path.join(...))`。
- `module.exports = { ... }` 478 檔 / `module.exports = fn` 237 檔 —— 兩種 export 形狀都存在，轉 TS 時對應不同寫法（見 §4.3）。
- 全專案 `node --check` 零語法錯誤。

### 1.3 外部依賴的型別現況

| 套件 | 型別來源 | 需不需要裝 @types |
|---|---|---|
| discord.js v14（360 檔使用） | 內建 | 否 |
| mongodb v6（9 檔直接 import，其餘走 client） | 內建 | 否 |
| luxon（85 檔） | 無 | **要** `@types/luxon` |
| express v4（httpServer） | 無 | **要** `@types/express@4` |
| axios / cheerio / pino / p-limit | 內建 | 否 |
| colors | 無（只用 `require("colors")` 的 String 擴充） | 需 `@types/colors` 或自寫 `.d.ts` |
| canvas / @resvg/resvg-js / satori / gif-encoder-2 / tyme4ts / opencc-js | 部分內建、部分無 | 個案處理，最壞用 `declare module` 塞一行 |

---

## 2. 架構體檢：七個會直接影響遷移的結構事實

### 2.1 `client` 是服務定位器（God Object）

`src/events/ready/connectDb.js`（**2,071 行**）在 ready 時把 **125 個 MongoDB collection** 掛到 `client` 上，全專案靠 `client.xxxCollection` 存取資料。跨全專案共有 **139 個不同的 `client.*` 屬性**在被讀取。

使用熱度前段：

```
client.miningProfilesCollection   221 次
client.userCoinsCollection        186 次
client.marketListingsCollection   102 次
client.userLevelsCollection       101 次
client.coinTransactionsCollection  89 次
client.stockMarketCollection       79 次
```

**對遷移的意義**：這其實是**好事**。因為存取集中在 `client` 這一個介面上，只要對 discord.js 的 `Client` 做一次模組擴充，**不用改任何一行業務程式碼**，全專案 1,000+ 處資料存取就同時有了型別與自動補全。這是整個計畫裡投入產出比最高的一步（見 §6.1）。

**長期債**：`connectDb.js` 同時負責「建連線 / 宣告 collection / 掛 client / 建索引」四件事，2,071 行無法 review。建議在 Phase 1 順手拆成 `src/db/collections.ts`（宣告 + 型別）與 `src/db/indexes.ts`（建索引），但**不要**在同一個 PR 裡做（見 §8 的單軸原則）。**已於 Phase 7 完成（#890），見 §10.3。**

### 2.2 `config` 是單一扁平命名空間

`src/config/index.js` 把 50 個 top-level JSON 用 `...spread` 併成一顆物件，**被 414 個檔案 import**（全專案最高）。

風險：
- **key 碰撞無聲無息**。兩個 JSON 若有同名 top-level key，後面的直接蓋掉前面，沒有任何警告。
- 沒有 schema，打錯 key 只會在執行時拿到 `undefined`。

**對遷移的意義**：`resolveJsonModule` 會讓 TS 從 JSON 內容**自動推導出精確的字面量型別**，不用手寫任何 interface，`config` 就會變成全專案最完整的型別來源之一；而且 spread 後的碰撞會因為型別不相容而被 tsc 當場抓出來。這是第二高 CP 值的一步，成本是 0（打開一個 compiler option）。

### 2.3 約定式載入器（目錄掃描）

`src/handlers/eventHandler.js` 用 `getAllFiles()` 掃 `src/events/<eventName>/` 的每個檔案，並在**每次事件派發時**逐一 `require` 後循序 `await` 執行；`validations/` 資料夾被映射成 `interactionCreate`。

實際影響：**每一次 interaction 都會跑過 89 個 handler**（每個自己比對 `customId` 前綴後 early return），而 `chatInputCommandValidator` / `autocompleteHandler` 每次還會呼叫 `getLocalCommands()` 重新組一次 111 個指令模組的陣列。

**對遷移的意義**：
1. 載入器靠「掃目錄 + extensionless require」運作 → 直接決定了必須編譯到 `dist/`（§4.1），且 `getAllFiles` 必須排除 `.d.ts` / `.map`。
2. handler 沒有型別契約（沒有 `interface ButtonHandler`），型別化時要補；補完就能在編譯期擋掉「忘了做 owner 驗證」以外的簽章錯誤。
3. 效能問題（89 個 handler 循序 await、每次重建指令表）**不在本次遷移範圍**，但 Phase 5 改 handler 時是順手引入 `customId prefix → handler` 註冊表的最佳時機。

### 2.4 資料存取沒有 DAO 層

全專案散落 **408 個 `findOne` / 319 個 `updateOne` / 96 個 `insertOne`**，直接寫在 feature service 裡。只有少數功能有集中入口（`features/mining/miningProfile.js` 的 `getOrCreate`、`features/bank/creditService.js` 的 `getProfile`）。DB 欄位用 snake_case（`batch_pass_expires_at`），程式碼變數用 camelCase。

**對遷移的意義**：不需要為了 TS 先蓋一層 Repository（那是另一個獨立的重構）。正確做法是**只定義 document interface**，讓 `Collection<MiningProfile>` 的泛型自動把型別推到每個 `findOne` 的回傳值。`updateOne` 的 `$set` / `$inc` 也會被 mongodb driver 的型別檢查（打錯欄位名會報錯）。

### 2.5 分層大致乾淨（優點，要守住）

抽查 `commands/mining/buff.js`、`commands/boss/attack.js` 等：指令層確實只做「取參數 → 呼叫 service → 呈現」，業務邏輯在 `features/`，呈現在 `features/*/xxxView.js`。CLAUDE.md 的架構規則有被遵守。

**對遷移的意義**：可以安全地**由下而上**轉換（utils → features → views → commands/handlers），每一層轉完都能獨立驗收。

### 2.6 循環依賴：盤點時 4 條，現在剩 1 條

盤點當時：

```
1) features/boss/bossBars.js        > features/boss/bossSkills.js
2) features/economy/grantCoins.js   > features/quests/questService.js
3) features/economy/grantCoins.js   > features/quests/questService.js > features/quests/questAssignmentService.js
4) features/barter/barterService.js > features/barter/barterView.js
```

**第 2、3 條已於 #827 解掉**，**第 1 條已於 #844 解掉**（都見 §10），現在
`madge --circular src` 只剩第 4 條。

以 347 個 feature 檔的規模來說這極低。TS 本身能處理循環 `require`（型別層不受影響），但第 2、3 條牽涉到 `grantCoins`（被 103 個檔案 import，全專案第二熱），轉換時型別推導會比較難看，所以在轉 `features/economy` 之前先用「把 quest hook 改成 eventBus 訂閱」的方式解掉了。

這四條**都是同一個形狀**：一邊頂層 `require`，另一邊用延遲 `require` 繞過去。

- ~~`bossBars` 頂層 require `bossSkills`（取 `skillDef`），`bossSkills` 則在函式裡
  `return require("./bossBars")`。~~ **#844 已解**：把純 config 查詢
  （`scfg` / `skillDef` / `castableSkills`）抽成 `bossSkillDefs.ts`，兩邊都只依賴它；
  `rallyLabel` 則從 `bossSkills` 移到真正讀血條狀態的 `bossBars`。`bossSkills` 仍然
  re-export 原本那幾個名字，呼叫端一行都不用改。
- `barterService` 在函式裡 require `barterView` 的 `buildSoldDmMessage`，`barterView`
  則頂層 require `barterService` 的 `computeFee` / `cfg` —— 這條是 service 去抓 view
  的訊息組裝函式造成的，等 Phase 4 轉 view 層時把方向擺正（view 依賴 service，
  不要反向）。

兩條都不急，但**「函式內 lazy require 同一個 feature 的另一支」這個寫法本身就是循環的
訊號**，轉檔時看到就該查一下 madge。

### 2.7 零測試 / 零 lint / 零 typecheck ← 最大風險

- `package.json` 的 `test` 是 `echo "Error: no test specified" && exit 1`。
- 沒有 eslint / prettier / jsconfig / tsconfig / editorconfig。
- CI（`.github/workflows/deploy.yml`）只做一件事：push 到 `master` 就 SSH 進 VPS `docker compose up -d --build`。**沒有任何 pre-merge 檢查**。

**對遷移的意義**：重構 156k 行而沒有測試 = 純靠人工驗收。但也不必為了遷移先補 100% 覆蓋率 —— TS 本身就是這個專案的第一道自動化防線。務實作法：

1. Phase 0 先補**CI typecheck gate**（擋住型別退步），這比補測試便宜一百倍。
2. 針對**純函式且高風險**的模組補 Node 內建 `node:test` 單元測試：`utils/levelMath.js`、`utils/choiceInput.js`、`utils/parseBetAmount.js`、`features/mining/equipDurability.js`、`features/buff/buffResolver.js`、`features/dungeon/battleEngine.js`。這幾支是「算錯會直接影響玩家財產」的核心，且無 I/O，好測。
3. 其餘靠「轉換不改行為」的紀律 + 分批上線（見 §8）。

**Phase 1 後補充**：第 1 點（CI typecheck gate）已完成，另外補了 `npm run smoke`
（`src/scripts/smoke.js`）—— 不連 Discord / MongoDB，驗原生模組、config JSON、
88 支指令與 192 支 handler 的載入與 export 形狀、HTTP 路由與 503 行為。tsc 看不到
這些（它不執行 `require`），所以這道關卡和型別檢查是互補的：**tsc 擋型別退步，
smoke 擋「載不起來」**。第 2 點的單元測試仍未動。

### 2.8 其他體檢發現（非阻塞，順手處理）

| 發現 | 數量 / 位置 | 建議 |
|---|---|---|
| `\|\| {}` / `?? {}` 防禦性空物件 | **770 處**（236 檔） | 違反 CLAUDE.md「不做防禦性空轉」；也是 TS 非 strict 模式下 **1,029 個錯誤的主因**（`{}` union 成員上沒有該屬性）。轉檔時一併移除 |
| `\|\| []` | 352 處 | 同上，但危害較小（array 存取不報錯） |
| `console.log` vs 統一 logger | 1,121 處 console.log，只有 57 檔用 `utils/logger` | 不在本計畫範圍，但轉檔時可順手換 |
| 目錄命名疑似重複 | `features/level` vs `features/leveling`、`features/reminder` vs `features/reminders`、`features/market` vs `features/marketplace` | 各自內容不同（例：`reminder` 是倒數提醒、`reminders` 是冷卻通知設定），但命名會誤導。**已於 Phase 7 統一改名，見 §10.3。** |
| `src/utils/cardRenderer.js` 硬寫 Worker 檔名 | `new Worker(path.join(__dirname, "cardRenderWorker.js"))` | 轉 `.ts` 後路徑仍指向編譯後的 `.js`，**只有在編譯到 dist 的方案下才正確**（又一個支持 §4.1 的理由） |
| `src/config/survey/index.js` 動態 require JSON | `require(path.join(templatesDir, file))` | tsc **不會**把這些 JSON 複製到 dist，必須加 copy 步驟（§7.1） |
| `findOneAndUpdate` 的 `res.value \|\| res` 死碼 | **135 處 / 61 檔**（marketplaceService 單檔 14 處；`.value \|\| upd` 41、`.value \|\| res` 28、`.value \|\| locked` 19、`.value \|\| updated` 17、`.value \|\| result` 6） | **Phase 1 由 tsc 抓出來的真實發現**。mongodb v6 的 `findOneAndUpdate` 預設回傳 `WithId<T> \| null`（文件本身），沒有 v5 的 `{ value }` 包裝，所以 `.value` 永遠是 undefined、`\|\| x` 那半邊永遠成立。**兩種下場**：`upsert` + `returnDocument: "after"` 時 `res` 必不為 null，行為正確；但**沒有 upsert 時 `res` 會是 null，`res.value` 直接丟 TypeError**（economy 轉換時實際踩到，見 §10 第二批）。各模組轉換時順手清掉（`miningProfile.js` 與 `features/economy/` 已清） |
| 原始 NUL 位元組當字串分隔符 | `features/casino/lottery/runDraw.js` 2 處（已於 #830 修正） | `${userId}\0${guildId}` 當 map key 的想法是對的，但寫成真正的 NUL 位元組而不是 `\0` 跳脫，`file(1)` 會把檔案判成 `data`、`grep` 當它是 binary 而**預設不顯示內容**（`git diff` 同樣印 `Binary files differ`）。改成跳脫字元，執行期完全等價。轉檔前可先跑 `grep -rlP '\x00' src` 確認沒有新增 |

---

## 3. 實測基準線（我真的跑了 tsc）

在 repo 根目錄用 `allowJs + checkJs` 掃全部 773 個 JS 檔，實測結果：

### 3.1 非 strict 模式：1,994 個錯誤

| 錯誤碼 | 數量 | 意義 | 處置 |
|---|---:|---|---|
| TS2339 | 1,352 | 屬性不存在 | 其中 **1,029 個是 `{}` 型別**（來自 `\|\| {}` 防禦寫法）→ 移除該寫法即消失 |
| TS2345 | 526 | 參數型別不符 | 多半是「同一函式在不同分支回傳不同形狀的物件」，推導出的聯集對不上 → 明確宣告回傳型別即解 |
| TS2353 | 71 | 物件字面量有未知屬性 | 同上 |
| 其餘 | 45 | 重複宣告、算術型別等 | 個案處理，多半是真 bug 的徵兆 |

**關鍵數字**：有錯誤的只有 **328 個檔案**，也就是 **445 個檔案（58%）在非 strict 模式下本來就零錯誤**。這 445 檔可以在 Phase 0 直接加 `// @ts-check` 鎖住，一行程式碼都不用改。

錯誤最集中的檔案（轉換順序要放後面）：

```
100  src/commands/fishing/fish.js
 57  src/events/interactionCreate/handleGuildClubButton.js
 54  src/features/theft/theftService.js
 51  src/features/fishing/fishService.js
 43  src/commands/mining/dungeon.js
 43  src/commands/guildClub/guild.js
 39  src/features/boss/bossEngine.js
 38  src/features/marketplace/marketplaceService.js
```

### 3.2 strict 模式：14,878 個錯誤（天花板）

| 錯誤碼 | 數量 | 意義 |
|---|---:|---|
| TS7006 | 8,099 | 參數隱含 any |
| TS7031 | 2,020 | 解構參數隱含 any |
| TS2339 | 1,581 | 屬性不存在 |
| TS7053 | 989 | 用字串當索引（`obj[key]`）|
| TS2345 | 583 | 參數型別不符 |
| TS18046 / TS18048 / TS18047 | 1,000 | `unknown` / 可能 undefined / 可能 null |

**解讀**：TS7006 + TS7031 = **10,119 個（68%）只是「函式參數需要寫型別」**。這不是要修的 bug，而是逐檔轉換時自然會寫下去的東西。真正需要動腦的是剩下的 ~4,700 個，平均分攤到 773 個檔案 = 每檔約 6 個。**這個數字證明逐檔轉換是可行的，不需要大重寫。**

### 3.3 由此決定的轉換順序

錯誤密度低 + 被依賴度高的先轉。被 import 次數排行（內部模組）：

```
414  src/config            ← Phase 1（零成本，只要開 resolveJsonModule）
100  features/economy/grantCoins
 99  constants/coin
 71  utils/safeAck
 68  utils/cronRegistry
 57  utils/logger
 52  utils/errorTracker
 51  utils/rateLimiter
 50  features/mining/miningProfile
```

---

## 4. 執行方式決策（都用實驗驗證過，不是查文件抄的）

### 4.1 決策一：編譯到 `dist/`，**不**用 Node 原生 type stripping

Node 22.18+（含本專案升級後的 Node 24）已經可以不帶 flag 直接 `node foo.ts`，一度看起來可以「完全不加 build step」。**實測否決**：

```js
// 實測：src/lib.ts 存在，lib.js 不存在
require("./src/lib.ts")   // ✅ 可以
require("./src/lib")      // ❌ MODULE_NOT_FOUND
```

Node 的 CJS resolver **不會**把 `.ts` 加進 extensionless 的副檔名搜尋序列。本專案有 **2,482 處 extensionless require**，代表每轉一個檔案就要同步改掉所有 import 它的檔案 —— 不可接受。

**結論**：採用標準方案 `tsc` 編譯整個 `src/`（含 `.js`，靠 `allowJs`）到 `dist/`，production 跑 `node dist/index.js`。

已實測驗證可行的三件事：

```
✅ tsc 以 allowJs 把 .js 原樣輸出、.ts 編譯輸出，混在同一個 dist 裡可以互相 require
✅ resolveJsonModule 會把「靜態 require 到的」 .json 一起複製進 dist
✅ .js 可以 extensionless require 編譯後的 .ts；.ts 也可以 extensionless import .js
```

另外，`dist/` 與 `src/` 同在專案根目錄下一層，所以所有 `path.join(__dirname, "../../fonts")` 這類路徑**編譯後依然正確**（`dist/utils/../../fonts` = `<root>/fonts`）。目錄掃描（`getAllFiles`）也會自然掃到 `dist/commands/`、`dist/events/`。

#### Phase 2 補充：tsc 對現有 `.js` 的輸出是可證明的純排版

把 776 個 `.js` 編譯到 `dist/` 之後逐檔比對原始碼（忽略 sourceMappingURL 註解）：

| 比對方式 | 相同 / 總數 |
|---|---|
| 逐字元 | 3 / 776 |
| 忽略空白 | 490 / 776 |
| 忽略空白 + 函式呼叫的尾逗號 | **776 / 776** |

也就是說 tsc 只做了三件事：重新縮排、刪空行、拿掉 `f(a, b,)` 這種尾逗號，
**沒有任何語意轉換**。原本擔心的 `useDefineForClassFields`（`target: ES2022` 會預設開啟，
會改變 class field 的語意）也不適用——全專案只有一個 class（`utils/lruCache.js`）且無繼承。

這讓「編譯到 dist」這個決策的風險從「要逐檔人工檢查」降到「只要驗 build 產物能載入」。

---

### 4.2 決策二：維持 CommonJS，**絕不**同時改 ESM

`"module": "commonjs"` 一路到底。CJS→ESM 是另一個完全獨立的遷移（牽涉 `__dirname`、動態 require、所有相對路徑要補副檔名），**兩件事同時做必翻車**。等 100% TS 之後再評估，而且大概率不需要做。

### 4.3 決策三：`allowJs: true` + `checkJs: false`，逐檔用 `// @ts-check` 開關

這讓「尚未轉換的 .js」不會噴錯阻擋 CI，而已經檢查過的檔案用一行註解鎖住品質。Phase 0 可以一口氣替 §3.1 那 445 個零錯誤檔案加上 `// @ts-check`。

### 4.4 決策四：strict 分段開啟

```
Phase 1  strict: false + noImplicitThis + alwaysStrict          （基準線 1,994 錯）
Phase 2.5 + strictNullChecks ✅ 已開（172 錯已全部清掉）
Phase 5  + noImplicitAny
Phase 7  strict: true + noUncheckedIndexedAccess（可選）
```

**`strictNullChecks` 的實測數字（Phase 2 後半量的）**：`tsc --noEmit --strictNullChecks`
全專案 **172 個錯誤**，遠低於 full strict 的 14,878。其中 `.ts` 檔只佔 4 個（全在
`xpGuards.ts`，都是 `config.whitelistChannelIds?.length` 這種防禦寫法造成的）；其餘
168 個在已經掛 `// @ts-check` 的 `.js`（`checkJs: false` 不會豁免掛了 `@ts-check` 的檔案），
最集中的是 `economyDailyReportScheduler.js`（28）、`handleDuelButton.js`（14）、
`surrender.js`（10）。

**實際清完後的分類（42 檔、172 錯 → 0）**：這 172 個錯誤幾乎都不是「少寫 null 檢查」，
而是四類型別推論問題，修法各自不同：

| 類別 | 佔比 | 症狀 | 修法 |
| --- | --- | --- | --- |
| service 回傳 union 沒宣告 | 最大宗 | `result.bail`、`res.rakeAmount`、`result.books` possibly undefined | 幫該 service 補 `@returns` discriminated union（見 §11 規則 5）。`{ ok: false }` 在 return 位置的物件字面值會被 widen 成 `boolean`，不宣告就沒有 discriminant 可窄 |
| `[]` / `null` 當初始值 → 推成 `never[]` / `null` | 次多 | `Type 'string[]' is not assignable to type 'never[]'`、`Type 'string' is not assignable to type 'null'` | 在字面值上加 `/** @type {T[]} */`；參數預設值寫成 `x = /** @type {T \| null} */ (null)` |
| 兩個三元運算子互相關聯但 TS 不知道 | 少 | `isPlaying ? calcOdds() : null` 後面在另一個 `isPlaying ?` 分支裡讀 `odds.x` | 把判斷倒過來推（`const win = ...; const lifetime = win === null;`），讓 TS 用 aliased discriminant 窄化 |
| 真的可能是 undefined | 少 | luxon `toISODate()`、`String.match()`、`Map.get()`、`process.env.X` | 不可能發生的補一行註解 + cast；真的會發生的（`process.env`）補 fail fast |

也就是說這個開關的成本主要是「幫既有 service 補回傳型別」，順帶把 config 驅動的
資料結構（QuestDef、EligibilityResult、StockTotals…）寫清楚，不是型別系統本身的問題。

#### ⚠️ `strictNullChecks` 關著的時候，discriminated union 只窄得掉「成功支」

這條直接影響 §11 規則 5（service 一律回傳 discriminated union）。實測（`--strict false`）：

```ts
type R = { ok: true; amount: number } | { ok: false; reason: string };

if (r.ok) return r.amount;          // ✅ 窄化成功支：可以
if (!r.ok) throw ...; r.amount;     // ✅ 窄化成功支：可以
if (r.ok) throw ...; r.reason;      // ❌ TS2339：失敗支窄不掉
if (!r.ok) return r.reason;         // ❌ TS2339：失敗支窄不掉

if (r.ok === false) return r.reason;  // ✅ 改用 === / !== 比較就可以
if (r.ok !== true) throw ...;         // ✅
```

原因是真假值窄化在 `strictNullChecks` 關著時無法把 `{ ok: true }` 從「falsy 分支」
排除掉。**所以在這個開關打開之前，凡是要讀失敗支（`reason` / `candidates`）的地方，
條件一律寫 `r.ok === false` 或 `r.ok !== true`，不要只寫 `!r.ok`。** 讀成功支維持
`if (!r.ok) return` 即可。

> ✅ **這個開關已在 Phase 2.5 打開**，所以上面這條限制已經解除：`!r.ok` 現在兩支都窄得掉。
> 留著這段是因為它說明了為什麼 §11 規則 5 存在——**前提是該 service 真的有宣告回傳型別**。
> 沒宣告的話 `ok` 會被 widen 成 `boolean`，union 根本沒有 discriminant，
> 寫 `=== false` 也救不了（實測：`theftService.surrender`、`duelService.acceptDuel`、
> `tradeService.sellMarket` 等 12 支 service 都是這樣，補上 `@returns` 後一次清掉 ~80 個錯誤）。

### 4.5 三個已驗證的地雷

**地雷 1：handler 轉 `.ts` 時用 `export default` 會靜默失效** ⚠️ 最危險

`eventHandler.js` 的判斷是 `if (typeof eventFunction === "function")`，不符合就只印一行 log 然後跳過。實測：

```
export default async function h() {}   →  typeof = object, keys: ['default']   ❌ handler 整個不會執行
async function h() {}; export = h;     →  typeof = function                    ✅
```

191 個 event 檔 + 111 個 command 檔都走這個 loader。**規則：所有 `module.exports = fn` 形狀的檔案，轉 TS 一律用 `export =`。**
同時建議在 Phase 0 就把 loader 改成相容寫法（`const fn = mod?.default ?? mod;`），把這個地雷永久拆掉。

**地雷 2：動態 require 的 JSON 不會進 dist**

`src/config/survey/index.js` 用 `require(path.join(templatesDir, file))` 掃模板目錄。tsc 看不到這種 require，`dist/config/survey/templates/` 會是空的 → bot 啟動時問卷直接失效。
解法：build 腳本加一行 `cp -r src/config/survey/templates dist/config/survey/` 或直接用 `fs.readFileSync + JSON.parse` 取代動態 require。`src/data/*.json`（`utils/dataPaths.js` 的 seed 來源）同理。

**地雷 3：`getAllFiles` 會掃到非 handler 檔案**

轉換後 `dist/events/*/` 只會有 `.js`，安全；但若之後在 `src/events/**` 放 `.d.ts` 或在 `src/commands/**` 放 `types.ts`，loader 會把它們當 handler/command require 進來。
解法：`getAllFiles` 加副檔名過濾（只收 `.js`，且排除 `.d.ts` / `.test.js` / `.map`）。

---

## 5. 分階段計畫

每個 Phase 都是**可以獨立上線、獨立回滾**的。括號內是粗估工作量（以單人、熟悉 codebase 為基準）。

---

### Phase 0 — 建立防線，不動任何一行業務程式碼（0.5–1 天）

**目標**：讓「型別退步」在 PR 階段就被擋下，而且此時專案連一個 `.ts` 都還沒有。

1. 裝 devDependencies：`typescript@5`、`@types/node@22`、`@types/luxon`、`@types/express@4`。
2. 新增 `tsconfig.json`（見 §7.2），`checkJs: false`、`noEmit: true`、`strict: false`。
3. `package.json` 加 `"typecheck": "tsc --noEmit"`，**不改任何既有 script**。
4. 新增 `.github/workflows/ci.yml`：PR 與 push 時跑 `npm ci && npm run typecheck`（現在會是綠的，因為 checkJs 關著）。
5. 修 §4.5 地雷 1：`eventHandler.js` / `getLocalCommands.js` 改成相容 `export default`。
6. 修 §4.5 地雷 3：`getAllFiles` 加副檔名過濾。
7. 把 §3.1 那 445 個零錯誤檔案加上 `// @ts-check`（用腳本批次加，再跑一次 typecheck 確認全綠）。

**驗收**：`npm run typecheck` 綠；bot 行為零變化（只改了 loader 的相容性）。
**風險**：極低。唯一會動到執行期的是 loader，改動不到 5 行。

---

### Phase 1 — 型別地基（1–2 天，整個計畫 CP 值最高的一段）

**目標**：在不轉換任何業務檔案的前提下，讓 `client.*Collection` 與 `config` 全專案有型別。

1. 建 `src/types/`：
   - `client.d.ts`：discord.js `Client` 模組擴充，宣告 126 個 collection + `database` + `voiceXpSessions`（見 §6.1）。用腳本從 `connectDb.js` 抽，沒有手打。
   - `db/` 下放 document interface。原訂「熱度前 10 名」，**實際只寫了 4 個**：`MiningProfile`（~90 欄）、`UserCoins`、`CoinTransaction`、`UserLevels`。理由見下方。
   - `command.ts`：`BibiCommand` 介面。實測 111 個指令檔的 export 形狀一致，一個介面涵蓋（套上去後 tsc 立刻抓出介面漏了 `testMode` / `botPermissions` 兩個欄位，已補）。
   - `handler.ts`：`EventHandler<K extends keyof ClientEvents>`、`InteractionHandler`、`ReadyHandler`。
   - `mongo.ts`：`fields<T>()` 寫入 helper（見 §6.1 決定二）。
2. `tsconfig.json` 打開 `resolveJsonModule`（Phase 0 已一併開了，config 立刻有型別，零改動）。
3. ~~幫沒有型別的套件補 `src/types/shims.d.ts`~~ —— **實測不需要**。discord.js、luxon、express、node-cron、opencc-js、gif-encoder-2、tyme4ts 的型別都解析得到（自帶 `.d.ts` 或已裝 `@types`），這一步整個刪掉。
4. 跑 `npm run typecheck` 維持 0 錯（checkJs 關閉 + 446 檔 `@ts-check`）。

**只寫 4 個 document interface 的理由**：寫 interface 的成本不在打字，而在「逐欄去 DB 和程式碼裡確認哪些欄位真的存在、型別是什麼」。`MiningProfile` 有 `defaultProfile()` 當 schema 單一真相來源可以對照驗證；其餘 6 個（`MarketListing`、`StockMarket`、`BossEvent`、`QuestProgress`、`UserInventory`、`GuildClub`）沒有這種集中定義，欄位散在各 service 的 `$set` 裡，硬寫出來的 interface 會是「猜的」——反而比 `Document` 更危險（看起來有型別，其實是錯的）。這 6 個改成**各自 feature 轉換時順手補**，那時正好要把該模組的欄位全部讀過一遍。

**驗收**（已通過）：任一個 `@ts-check` 檔案裡 `client.` 會列出 126 個 collection；`client.miningProfilesCollection.findOne()` 的回傳值有 `MiningProfile` 型別（實測 `prof.batch_pass_count` 推導為 `number`、`client.notAThingCollection` 報 TS2339）。
**風險**：型別檔本身為零（不進執行期），但決定一的兩個配套改動有行為變更，見 §6.1。

---

### Phase 2 — 葉節點 utils / constants 轉 `.ts`（3–5 天）

**目標**：第一批真的 `.ts` 檔案 + 把 build pipeline 跑通。

**範圍**：`src/constants/*`（4 檔）、`src/utils/` 裡無專案內部依賴的純函式：
`levelMath`、`levelTier`、`parseBetAmount`、`choiceInput`、`lruCache`、`rateLimiter`、`safeAck`、`xpGuards`、`xpMultiplier`、`plainifyUserMentions`、`changeTraditional`、`getAllFiles`、`dataPaths`、`errorTracker`、`cronRegistry`、`logger`。

**同時完成**：
- §7.1 的 build / Docker / npm script 改造（這是第一次真的需要 `dist/`）。
- 針對 `levelMath` / `choiceInput` / `parseBetAmount` 補 `node:test` 單元測試（§2.7），`npm test` 從 `exit 1` 變成真的會跑。

**驗收**：`npm run build && node dist/index.js` 能正常啟動並連上 Discord；`npm test` 綠；Docker image build 成功。
**風險**：中（第一次改部署流程）。回滾 = revert 該 PR，Dockerfile 回到 `node src/index.js`。
**建議**：這個 Phase 的部署改造**單獨一個 PR**，先在 VPS 上手動 `docker compose up --build` 驗一次再合。

---

### Phase 3 — 核心 feature service 轉換（持續進行，每週 1–2 個模組）

**目標**：把「算錯會影響玩家財產」的業務邏輯型別化，這是遷移的真正價值所在。

建議順序（依賴少 → 多、錯誤少 → 多）：

```
1. features/buff/*          ✅ 第一批（#826）
2. features/economy/*       ✅ 第二批（#827 解循環 + #829 轉 15 檔）
3. features/mining/*        ✅ 第三批（上半 17 檔資料層 + 下半 dungeonService / mineService）
4. features/fishing/*       ✅ 第四批（6 檔）
5. features/guildClub/*  ✅ 第五批（#838 service 15 檔 + #839 view 3 檔）
6. features/stock/*        ✅ 第六批（#841 service 17 檔 + view 3 檔）
7. features/boss/*、features/dungeon/*  ✅ 第七批（#843 dungeon 6 檔 + #844 boss service 10 檔 + #845 boss view 4 檔）
8. features/marketplace/*、features/theft/*  ✅ 第八批（#847 marketplace 5 檔 + #848 theft 4 檔）
```

**每個模組的收尾動作**：補齊它用到的 collection document interface（Phase 1 只寫了前 10 名）。

**驗收**：每個模組轉完後，該模組的 `|| {}` 防禦寫法歸零、`tsc` 零錯誤、相關指令在測試伺服器手動走一次 happy path + 一條失敗路徑。

#### 第一批：buff 解析鏈（已完成）

轉了 `buff/{buffResolver,buffLabels,roleCdPerks}` + `mining/{buffResolver,twitchPerks}`，
外加新的共用 `utils/memberRoles.ts`。範圍是「一條依賴鏈」而不是「一個資料夾」——
`buff/buffResolver.getMiningResolve` 的回傳型別整個長在 `mining/buffResolver.resolve`
上面，只轉上游那半邊的話下游還是 `any`。

這一批學到的三件事，後續模組照做：

1. **`interaction.member` 有兩種形狀**。快取命中是 `GuildMember`（`roles` 是
   `GuildMemberRoleManager`，帶 `cache`），沒命中是 `APIInteractionGuildMember`
   （`roles` 只是 `string[]`）。全專案寫了二十幾處 `member?.roles?.cache?.has(id)`，
   靠 `.cache` 取到 `undefined` 自然回落成「沒有這個身分組」。`.ts` 不能這樣寫
   （`string[]` 沒有 `cache`），所以抽了 `utils/memberRoles.ts` 的 `hasRole()` /
   `hasRoleCache()`，把那個回落寫明白。之後每個碰 member 的模組都用它。
2. **「先建物件再補欄位」要改成一次組好**。`getMiningResolve` 原本拿
   `resolve()` 的回傳值當暫存，再 `base.guildClubLuckBonus = …` 補六個欄位；
   `.ts` 下這是型別錯誤。改成算完再 spread 成一個字面值（同 Phase 2.5 的
   `economyDashboard`）。這個模式在 feature 層很常見，轉檔時先搜 `base.` / `out.`。
3. **config 推出來的型別會太窄**。`events.json` 現有四個活動都沒有
   `miningQtyBonus`，但 `eventEngine.getMiningQtyBonus()` 支援它，直接讀就 TS2339。
   這種「config 沒用到但程式支援」的鍵要自己宣告介面，不能靠 JSON 推導。

**驗收結果**：`tsc` 0 錯、`npm test` 24/24、smoke 5/5（111 指令檔 / 88 註冊 /
191 handler 與轉換前一致）。另外把轉換前的 `src` 整棵 checkout 出來，拿舊版 `.js`
與新版 `dist/` 逐組比對輸出：`resolve()` 7056 組（14 種 member × 504 種 profile）、
`buffLabels` 384 組、`buff/buffResolver` 的八支非同步函式 1584 組（含公會宴會
生效 / 過期 / 壞時間戳），差異全部為 0。

---

### Phase 4 — view 層轉換（與 Phase 3 交錯進行）

**目標**：讓 CLAUDE.md 的 UX 規則由「人工 review」升級成「編譯期阻擋」。

164 個檔案使用 `ContainerBuilder`。轉成 `.ts` 之後，CLAUDE.md 裡明文列出的那條坑 ——
**「`addComponents` 不存在於 ContainerBuilder」** —— 會直接變成編譯錯誤，不用再靠人記得。
同理，`addActionRowComponents` / `addSectionComponents` 的參數型別也會被檢查。

另外可以用型別把專案規則編碼進去（見 §6.3）：
- `customId` 用 template literal type 約束成 `${prefix}_${string}`，讓「忘了帶 ownerId」無法通過編譯。
- 元件數量上限（CLAUDE.md UX #8 的 40 個）無法用型別表達，但可以在 `buildContainer` 包一層 runtime assert。

---

### Phase 5 — commands / events / handlers 轉換（持續進行）

**目標**：指令與互動層全面套上 `BibiCommand` / `InteractionHandler` 介面。

- **務必遵守 §4.5 地雷 1**：`export =`，不要 `export default`。
- 轉換 `src/events/interactionCreate/` 時，順手引入 `customId prefix → handler` 註冊表，解掉 §2.3 的「每次互動跑 89 個 handler」。這是行為變更，**獨立 PR**。
- `src/httpServer/`（16 檔）可以在這個階段一起做，`@types/express` 會把 `req.params` / `req.query` 型別化，順便讓 `docs/BIBI_BOT_API_CONTRACT.md` 的回應格式有機會抽成共用型別（未來可以匯出給 bibi-website 用）。

---

### Phase 6 — 收尾（1–2 天）

> 已完成（2026-12-23），實際做法與驗收結果見 §10.2。

1. `src/index.js` → `src/index.ts`（含那段 undici multipart patch，`client.rest.options.makeRequest` 的覆寫需要 `@ts-expect-error` 或型別斷言）。
2. `scripts/` 與 `src/scripts/` 維運腳本轉換（或維持 `.js` 並在 tsconfig 排除）。
3. 移除所有 `// @ts-check` 註解（此時已無 `.js`）。
4. `allowJs: false`、`strict: true`。
5. CI 加 `tsc --noEmit` 以外的 `eslint` + `@typescript-eslint`（可選）。

---

### Phase 7 — 結構性重構（遷移完成後，獨立專案）

這些**不屬於**TS 遷移，但遷移完成後做起來會安全很多：

- ✅ interactionCreate 的 handler 註冊表（#888 / #889，2026-12-23）。
- ✅ 拆 `connectDb.ts`（2,091 行）→ `db/collections.ts` + `db/indexes.ts`（#890，2026-12-23）。
- ✅ 統一目錄命名（`level`/`leveling`、`reminder`/`reminders`、`market`/`marketplace`，外加兩個 snake_case 目錄，2026-12-23）。
- `console.log`（1,131 處）→ 統一 logger。
- `client` 服務定位器 → `db` 物件注入（移除 125 個掛在 Client 上的屬性）。

進度明細見 §10.3。

---

## 6. 型別骨架設計（Phase 1 實際要寫的東西）

### 6.1 `src/types/client.d.ts` —— 最高 CP 值的一個檔案

```ts
import type { Collection, Db, Document } from "mongodb";
import type { MiningProfileDoc, UserCoinsDoc, UserLevelsDoc, CoinTransaction } from "./db";

declare module "discord.js" {
  interface Client {
    database: Db;

    // 熱度前段：有精確 document 型別
    miningProfilesCollection: Collection<MiningProfileDoc>;
    userCoinsCollection: Collection<UserCoinsDoc>;
    userLevelsCollection: Collection<UserLevelsDoc>;
    coinTransactionsCollection: Collection<CoinTransaction>;

    // 尚未定義 document 的：先掛 Document，之後逐步換掉
    bingoHallCardsCollection: Collection<Document>;
    // ...（共 126 個）
  }
}
```

兩個設計決定（已拍板，Phase 1 實作如下）：

**決定一：不加 `?`（non-optional），但讓它變成真的。**

原本的選項是加 `?` 把 undefined 攤在型別上，代價是 Phase 3 之後每個存取點都要寫 guard。實際盤點後選了反方向：`client.*Collection` 全部宣告為必填，然後**動手讓執行期真的不可能是 undefined**。兩個配套改動（有行為變更，不是純型別）：

1. `src/events/ready/connectDb.js`：缺 `MONGO_URI` 時從「log 警告後 return，讓 bot 帶著空 DB 繼續跑」改成 `process.exit(1)`。原本的行為是每一支指令各自在摸到 undefined collection 時爆 TypeError，等於把一個設定錯誤攤成上百個不相干的錯誤訊息。
2. `src/httpServer/middleware/requireDatabase.js`（新檔）：掛在 `/api` 底下，`client.database` 還沒掛上來時一律回 `503 { error: "starting" }`。
   這個不是假想狀況——`src/index.js` 的 `startHttpServer(client)` 在 `client.login()` **之前**就執行，而 collection 是在 ready 事件的 `connectDb` 才掛上去，中間有一段真實空窗期。實測：舊行為下 `GET /api/v1/u/:userId`（公開端點，無 auth、4 處 collection 存取、零 guard）在這段期間回 TypeError 500；加了 middleware 後回 503，`/health` 與 `/diagnostics` 不受影響（它們就是用來回報「還沒好」的）。

剩下的洞：MongoDB 連線**失敗**（URI 有設但連不上）時仍然只 log 不 exit，那段期間 Discord 指令還是會爆。沒有一併改是因為連線失敗通常是暫時性的，直接 exit 會變成重啟迴圈——這個 trade-off 留給之後決定，HTTP 那邊已經被 middleware 蓋住。

既有的 314 個 `if (!client.xCollection) return;` 不急著清：它們現在只是恆真判斷，留著不影響型別，各模組轉換時順手移除即可。

**決定二：有 `normalize()` 邊界的模組走兩層型別。**

```ts
// 寬鬆層：DB 原樣，舊文件可能缺欄位
export type MiningProfileDoc = Partial<MiningProfile> & {
  userId: string;
  guildId: string;
};

// 領域層：normalize() 之後，業務邏輯拿到的東西，全必填
export interface MiningProfile { /* ~90 個欄位 */ }
```

`Collection<XxxDoc>` 用寬鬆層（讀出來的東西本來就可能缺欄位），`normalize()` 是唯一的轉型點，之後的業務邏輯一律吃全必填的 `Xxx`。好處是「舊文件缺欄位」這件事只在 DB 邊界存在，不會汙染到 50 個 `getOrCreate()` 呼叫端——否則每個欄位存取都要 `?.` 或 `?? 0`，等於把 §2.8 要清掉的防禦寫法用型別正當化。

配套的三件事：

- **DB 欄位名原樣保留，不做 camelCase 對應**。各 collection 的命名慣例本來就不一致（`miningProfiles` / `marketListings` / `bossEvents` 是 snake_case，`userCoins` / `userLevels` / `stockMarket` 是 camelCase，`marketListings` 甚至同時有 `guild_id` 和 `userId`）。加一層對應只會製造「程式裡叫 A、DB 裡叫 B」的查詢地獄。
- **interface 要和 `defaultProfile()` 互相驗證**。`defaultProfile()` 加上 `@returns {MiningProfile}` 之後，tsc 會雙向檢查：interface 多一個欄位 → `defaultProfile` 報 TS2741（少給）；型別寫錯 → 報 TS2322。實測兩個方向都會擋下來，所以 interface 不會偷偷和真實 schema 脫節。
- **寫入側加 `fields<T>()` helper**（`src/types/mongo.ts`）。這是因為實測發現 `Collection<T>` **抓不到** `$set` / `$inc` / filter 裡的欄位名打錯（mongodb 自己的 `StrictUpdateFilter` 也抓不到，因為它的 `StrictMatchKeysAndValues<T>` 結尾是 `& Document`）。`fields<T>()` 用 `NestedPaths` 把合法路徑列舉出來，實測可以擋下 `conut`（TS2561）、`"backpack.stoen"` / `"fish_bag.shrak"` / `"repair_tools.mithril"`（TS2353），同時照常接受合法的 dot-notation。

產生這 126 行的方法：直接從 `connectDb.js` 用腳本抽（`grep -oP 'client\.\w+Collection'`），不要手打。

### 6.2 `src/types/command.ts`

```ts
import type { SlashCommandBuilder, SlashCommandSubcommandsOnlyBuilder,
              ChatInputCommandInteraction, AutocompleteInteraction, Client } from "discord.js";

export interface BibiCommand {
  data: SlashCommandBuilder | SlashCommandSubcommandsOnlyBuilder;
  run: (client: Client, interaction: ChatInputCommandInteraction) => Promise<void>;
  ephemeral?: boolean;
  devOnly?: boolean;
  autocomplete?: (client: Client, interaction: AutocompleteInteraction) => Promise<void>;
}
```

實測：111 個指令檔全部 export `data` + `run`，20 個帶 `ephemeral`、14 個帶 `autocomplete`、8 個帶 `devOnly` —— 介面一次到位，沒有例外要處理。

### 6.3 eventBus 的型別化事件表（小改動、大收益）

`src/features/eventBus/index.js` 目前把 payload 契約寫在**註解**裡。改成型別：

```ts
export interface BusEvents {
  "coin.delta":      { userId: string; guildId: string; delta: number; source: string; meta?: unknown;
                       member?: MemberLike; username?: string };
  "item.gained":     { userId: string; guildId: string; itemType: string; itemId: string; qty: number; source: string };
  "mine.done":       { userId: string; guildId: string; ore: string; qty: number; mineCountTotal: number };
  "boss.attacked":   { userId: string; guildId: string; bossId: string; damage: number; isCounter: boolean; phaseAfter: number };
  // ...
}

export function on<K extends keyof BusEvents>(e: K, fn: (p: BusEvents[K]) => unknown): () => void;
export function emit<K extends keyof BusEvents>(e: K, payload: BusEvents[K]): void;
```

之後 `emit("mine.done", { ... })` 少帶欄位、打錯事件名都會在編譯期爆掉。這正是 CLAUDE.md 想用註解維持的契約，改由編譯器執行。

`coin.delta` 的 `member` / `username` 是 #827 加的：quest 與稱號 hook 從 `grantCoins`
內部搬到 `events/ready/coinQuestListener.js` 之後，訂閱者要靠它們發完成通知。這也是
目前唯一有實際訂閱者的事件 —— 真要型別化，從它開刀收益最直接。

### 6.4 config 型別

**不要手寫 interface。** 打開 `resolveJsonModule` 後 `src/config/index.js` 的回傳型別會自動從這 50 個 JSON 推導出來（含每個 key 的字面量型別）。只有兩件事要補：

- `src/config/server.js`（動態組的部分）加 JSDoc 或轉 `.ts`。
- `src/config/survey/index.js`（動態掃模板）明確宣告回傳型別。

---

## 7. 建置 / 部署變更

### 7.1 `package.json`

**Phase 2 實作結果**（與原本的草案有數處出入，見下）：

```jsonc
{
  "scripts": {
    "clean": "node scripts/clean.js",
    "build": "npm run clean && tsc && node scripts/copyAssets.js",
    "build:dev": "tsc && node scripts/copyAssets.js",
    "start": "node --enable-source-maps dist/index.js",
    "typecheck": "tsc --noEmit",
    "smoke": "npm run build && node ./dist/scripts/smoke.js",
    "smoke:dist": "node ./dist/scripts/smoke.js",
    "start:dev": "nodemon --watch src --ext ts,js,json,cjs --exec \"npm run build:dev && node --enable-source-maps dist/index.js\"",
    "reset-equip-wear": "node ./dist/scripts/resetEquipWear.js",
    "update-calendar": "node ./src/scripts/updateCalendar.js",
    "verify-calendar": "node ./src/scripts/verifyCalendar.js"
  }
}
```

1. **`copy:assets` 改成 `scripts/copyAssets.js`**，不用 `cp -r`。原草案的
   `cp -r src/config/survey/templates dist/config/survey/ && cp -r src/data dist/`
   有兩個問題：寫死了「只有這兩個目錄有資產」（之後新增就會漏，而且是到正式環境才炸），
   以及 `cp --parents` 這類寫法在 macOS 上行為不同。改成 Node 腳本無差別複製 src 底下
   **全部** JSON（實測 56 個）並印出數量，build log 一眼看得出有沒有少。
2. **`start` 加 `--enable-source-maps`**（搭配 `tsconfig` 的 `sourceMap: true`）。
   實測有效：假 token 啟動時的 stack trace 指向 `src/index.js:138`，而不是 `dist/`。
3. **`start:dev` 改成「增量編譯 + 跑 `dist/`」，沒有換成 `tsx`**（Phase 2 後半）。
   第一批葉節點轉 `.ts` 之後 `node src/index.js` 就死了，兩個選項是加 require hook
   讓 dev 繼續跑 src、或 dev 也跑編譯產物；取後者，dev 與正式共用同一個 loader，不會
   有只在其中一邊出現的 bug。代價是存檔後要等 `tsc` 增量編譯（首次 11 秒、之後約 3 秒）。
4. **`build` 前面加 `npm run clean`，且 `tsBuildInfoFile` 指到 `dist/.tsbuildinfo`**。
   `incremental: true` 的快取預設寫在專案根目錄，於是「手動刪掉 `dist/` 但快取還在」時
   `tsc` 會判定沒有檔案變更、一個檔案都不產出、還是 exit 0（實測確實產出空的 `dist/`）。
   快取放進 `dist/` 再由 `clean` 一起刪，就不會有「build 成功但 dist 是空的」。
   需要增量的場合（`start:dev`）用 `build:dev`，不清空。
5. **`smoke` 改成 `npm run build && node ./dist/scripts/smoke.js`**：src 版已經跑不起來
   （同第 3 點）。CI 已經 build 過，跑的是不重複 build 的 `smoke:dist`。
   **在已部署的容器裡也只能用 `smoke:dist`**：映像 build 完跑過 `npm prune --omit=dev`，
   `typescript` 被清掉了，容器內沒有 `tsc`，`smoke` 的第一步 `npm run build` 會失敗。
6. `test` 維持原樣：單元測試是 Phase 2 的後半段，還沒做。
7. **`update-calendar` / `verify-calendar` 刻意留在 `src/`**：它們寫的是
   `__dirname/../data/calender.json`，也就是 repo 裡那份（要 commit 進版控、隨映像部署）。
   指向 `dist/` 會寫到容器內的暫存副本，等於什麼也沒做。只有 `reset-equip-wear`
   這種「會 require src 模組、在容器裡跑」的才改指 `dist/`。

### 7.2 `tsconfig.json`（Phase 0 版本）

```jsonc
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023"],
    "module": "commonjs",
    "moduleResolution": "node10",
    "rootDir": "src",
    "outDir": "dist",
    "allowJs": true,
    "checkJs": false,          // Phase 0：逐檔用 // @ts-check 開
    "noEmit": true,            // Phase 2 改成 false 並啟用 outDir
    "resolveJsonModule": true, // Phase 1 打開
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "strict": false,           // 依 §4.4 分段開
    "types": ["node"]
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist"]
}
```

`skipLibCheck: true` 是必要的（discord.js + mongodb 的 d.ts 互相檢查會很慢）。

### 7.3 `Dockerfile`（Phase 2 改造）

現況是單階段 + `npm install --omit=dev` + `node src/index.js`。加入 build 後最小改動版本：

實際落地的版本就是這樣（apt 那段完全沒動）：

```dockerfile
COPY package.json ./
RUN npm install                      # 需要 devDependencies 才能 build
COPY . .
RUN npm run build && npm prune --omit=dev
CMD ["node", "--enable-source-maps", "dist/index.js"]
```

**注意**：不要改成 multi-stage —— `canvas` / `@resvg/resvg-js` 是原生模組，跨 stage 複製 `node_modules` 容易踩到 ABI / 系統函式庫問題。單階段 + `npm prune` 最安全，代價是 image 大一點。

`.dockerignore` 加 `dist`（避免把本機 build 結果帶進去）；`.gitignore` 也加 `dist`。

#### 為什麼是 `node:24-slim`（Phase 0 已先行升級）

Node 22（Jod）2027-04-30 就 EOL，而且已進入 maintenance，所以在動 build pipeline **之前**先把執行環境升掉，
讓「換 Node」與「加 build step」是兩次獨立可回滾的變更。選 24 而不是 26 的理由是 **Debian base 不變**：

| tag | Debian base | Node |
|---|---|---|
| `node:22-slim`（原本） | bookworm | 22.24.0 |
| **`node:24-slim`（現在）** | **bookworm** | **24.24.0** |
| `node:26-slim` | **trixie** ← 換 OS | 26.15.1 |
| `node:26-bookworm-slim` | bookworm | 26.15.1 |

Dockerfile 那串 `apt-get install`（Cairo / Pango / libjpeg62-turbo / libgif7 …）綁的是 Debian 的套件名，
換到 trixie 會有套件改名的風險（Debian 13 的 time_t 轉換改過一批 lib 的名字），而這個容器裡沒有 docker daemon，
無法在 merge 前實證。留在 bookworm 就完全沒有這個問題，而 Node 24 LTS 支援到 2028-04，已經夠遠。

升級前已實測（本機裝 Node 24.24.0 與 26.15.1 各跑一次）：

```
✅ npm install --omit=dev（與 Dockerfile 同一條指令）成功
✅ 18 個 runtime 依賴全部載入，含 canvas / @resvg/resvg-js / gif-encoder-2 等原生模組
   （canvas 3.x 走 N-API，prebuild 與 Node ABI 無關，所以跨版本不用重編）
✅ loader smoke test：111 指令 / 191 事件 handler 全通過
✅ 假 token 啟動：模組圖完整載入、HTTP server 正常
```

**唯一還沒實證的是 `docker build` 本身**（容器內沒有 docker daemon，Debian 套件庫也不在網路白名單）。
由於 base OS 沒變，風險極低；真的要先確認的話在 VPS 上跑一次 `docker build -t bibi-bot:node24-test .` 即可。

未來要再往 Node 26 / trixie 走時，記得那是「換 OS」，要單獨一個 PR 並實際 build 過。
另外注意 Node 24/26 帶的是 **npm 11**，它對 install script 的授權政策比 npm 10 嚴（會出現
`install scripts not yet covered by allowScripts` 警告）；目前仍會執行，但未來若改為強制阻擋，
Dockerfile 的 `npm install` 會安靜地不編 canvas，要留意。

### 7.4 CI

現在 `.github/workflows/deploy.yml` 只在 push master 時部署。新增 `ci.yml`：

```yaml
on: [pull_request, push]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22' }
      - run: npm ci
      - run: npm run typecheck
      - run: npm test
      - run: npm run build        # Phase 2 之後加
```

**重要**：deploy.yml 的流程是 VPS 上 `git pull + docker compose up --build`，**build 失敗等於部署失敗**。所以 CI 的 `npm run build` 必須在 merge 前就是綠的，否則 master 一推就是壞的部署（舊容器會繼續跑，但新版上不去）。

---

## 8. 轉換單一檔案的標準流程（SOP）

1. **先讀，不要改**：確認這個檔案的 export 形狀（`module.exports = fn` → `export =`；`module.exports = {}` → 具名 export）。
2. `git mv foo.js foo.ts`（用 `git mv`，保住 blame 歷史）。
3. `require` → `import`。`module.exports` → `export` / `export =`。
4. 跑 `npx tsc --noEmit`，由上往下修錯誤。
5. 修錯誤時的優先順序：
   - **參數型別**（TS7006/7031）：直接寫上去，不要用 `any`。
   - **`|| {}` 造成的 `{}` union**（TS2339）：移除防禦寫法（符合 CLAUDE.md「不做防禦性空轉」），而不是加 `as any`。
   - **回傳形狀不一致**（TS2345/2353）：替函式寫明確的回傳 interface。`{ ok: false, reason: string } | { ok: true, ... }` 這種 discriminated union 是本專案 service 的標準回傳形狀，寫成型別後呼叫端的 `if (!result.ok) return` 會變成真正的型別窄化。
   - **真的無解**：`// @ts-expect-error <原因>`（會在問題消失時自己報錯，比 `@ts-ignore` 好），禁止用 `as any` 蓋過去。
6. 手動驗收：該檔案對應的指令在測試伺服器走一次成功路徑 + 一次失敗路徑。
7. commit。

### PR 規則（單軸原則）

- **一個 PR 只做一件事**：要嘛「轉型別」，要嘛「改行為」，不可混。混在一起的 PR 無法 review，出問題也不知道是型別改壞還是邏輯改壞。
- 一個 PR 的轉換範圍 ≤ 一個 feature 子目錄。
- PR 描述要寫「這次轉了哪些檔案 / 順手移除了幾個 `|| {}` / 有沒有行為變更（預設應該是「無」）」。
- 任何「順手修的 bug」獨立成 PR，並在描述說明是轉換過程發現的。

---

## 9. 風險清單與回滾

| 風險 | 機率 | 影響 | 對策 |
|---|---|---|---|
| handler 用 `export default` 導致靜默失效 | 高（最容易犯） | 嚴重：功能整個不動但不報錯 | Phase 0 先改 loader 相容；SOP 第 1 步強制確認 export 形狀 |
| 動態 require 的 JSON 沒進 dist | 高 | 中：問卷 / data seed 失效 | `copy:assets` script；Phase 2 部署前手動驗證 `dist/` 內容 |
| build 失敗 → master 部署中斷 | 中 | 中：新版上不去，舊容器續跑 | CI 在 merge 前跑 `npm run build` |
| 轉換時「順手」改了行為 | 中 | 嚴重：玩家財產計算出錯 | 單軸原則；每個 PR 都要手動走一次 happy + error path |
| 原生模組（canvas/resvg）在新 Docker 流程壞掉 | 低 | 嚴重：繪圖全掛 | 維持單階段 Dockerfile，不做 multi-stage |
| ~~`strictNullChecks` 開啟後 `client.*Collection` 到處要 guard~~ | — | — | **已解決**：§6.1 決定一改成 non-optional + 執行期 fail fast / 503，不需要 guard 也不需要 `requireDb()` helper |
| `connectDb` fail fast 後，設定錯誤變成「容器一直重啟」 | 低 | 低：但要看得懂 log | 只在「缺 `MONGO_URI`」時 exit（永遠不會自己好的設定錯誤），連線失敗仍只 log |
| `src/types/db/` 的 interface 與真實 DB 脫節 | 中 | 中：型別說謊比沒型別更危險 | 有 `defaultProfile()` 可對照的才寫 interface（見 Phase 1）；其餘維持 `Document` 直到該模組轉換 |
| 遷移做到一半停擺，長期停在混合狀態 | 中 | 低 | 混合狀態本身是穩定的（allowJs），不會壞掉；但要避免 `src/types/` 的 document interface 與實際 DB 脫節 |

**回滾策略**：每個 Phase 都是獨立 PR，revert 即可。Phase 2（部署改造）是唯一需要在 VPS 上驗證的節點 —— 合併前先在 VPS 手動 `docker compose build` 跑一次。

---

## 10. 進度追蹤指標

建議在 README 或本文件維護一張表，每個 PR 更新：

計數方式（在 repo 根目錄跑，才不會跟 `dist/` 混在一起）。表格與文末那行指令**算的是同一件事**，
`|| {}` 一律數「出現次數」而不是「行數」（同一行寫兩次要算兩次）：

```bash
echo "ts=$(find src -name '*.ts' | wc -l)" \
     "js=$(find src -name '*.js' | wc -l)" \
     "tscheck=$(grep -rln '@ts-check' src --include=*.js | wc -l)" \
     "guard=$(grep -rho '|| {}' src | wc -l)"
```

| 指標 | 現況（Phase 5 完成，2026-12-22） | Phase 3 目標 | Phase 5 目標 | 完成 |
|---|---:|---:|---:|---:|
| `.ts` 檔案數 / 總數 | **837** / 839 | 80 / 794 | 500 / 794 ✅ | 835 / 835 |
| `tsc --noEmit` 錯誤數 | 0（checkJs 關閉 + 逐檔 @ts-check） | 0 | 0 | 0 |
| strict 旗標 | `strictNullChecks` ✅ | 同左 | + `noImplicitAny` | `strict: true` |
| 有 `// @ts-check` 的 `.js` | **2**（只剩 `config/index.js`、`config/server.js`） | 450 | — | — |
| `\|\| {}` 防禦寫法 | **708** | < 700 | < 200 | 0 |
| 有 document interface 的 collection | **112** / 126 | 10 / 126 | 60 / 126 ✅ | 126 / 126 |
| 有宣告回傳 union 的 service | **50+** | 30 ✅ | — | — |
| 單元測試檔案數 | **6**（33 個 test case） | 6 | 10 | — |
| `madge --circular` 循環數 | **0**（盤點時 4） | 2 ✅ | 2 | 0 |

**Phase 5 已全部完成：`src/` 底下只剩 2 個 `.js`**，就是刻意保留的
`src/config/index.js` 與 `src/config/server.js`（理由見 Phase 5 第一批，留到
Phase 6 連同 module 設定一起處理）。`features` / `utils` / `commands` / `events` /
`httpServer` / `scripts` / `tool` / `services` / `handlers` 與進入點全是 TypeScript。

Phase 5 第三批（`src/events/` 193 檔 33,914 行）已完成，分四個 PR：
#876 `interactionCreate` 前 39 支、#877 `interactionCreate` 其餘 50 支、
#878 `ready` 80 支（含 13 支把手動觸發 API 掛在函式上的排程器，一律
`export = Object.assign(fn, { … })`）、#879 其餘 24 支（messageCreate 7、
voiceStateUpdate 3、validations 2、threadDelete 2、guildMemberRemove 2、
guildMemberAdd 2、threadUpdate / messageReactionAdd / inviteDelete /
inviteCreate / guildMemberUpdate / guildCreate 各 1）＋本節紀錄。

這一批每個 PR 都跑同一套驗證：`tsc --noEmit` 0 錯、完整 `npm run build`、
`npm run test:dist`、`npm run smoke:dist`、`madge --circular`（src 與 dist），
再加上兩道只有這批才做得到的比對——**193 個事件模組的 export 形狀逐一對照
master**（`typeof` 與掛在函式上的 enumerable 屬性都印出來，零差異）與
**編譯產物正規化 diff**（把 tsc 的 `__importStar` 樣板、`require` 行、
`mod_1.` 前綴與函式名正規化掉之後逐檔人工看剩下幾行）。後者抓到的
真實問題見下方。

第三批順手修好 / 釐清的：高級陷阱合成的「達上限丟棄」提示讀
`craft.advancedTrap.blocksPerCraft`，但該欄位只存在於 `tiers.<階>` 底下，
一直退回寫死的 4（改由 `craftService` 回傳實際值）；keno 的 `parseCustomId`
補上判別聯集；商店購買後的裝備按鈕判斷區分 `insertOne` 結果與
`findOneAndUpdate` 文件兩種形狀；市集買入的手續費私訊改判 `fee` 欄位。
另有四處「config 裡根本沒有這個 key、實際一直走寫死預設值」的讀取
（`boss.saturdaySpawn.name` / `.emoji`、`stockSystem.tickHeartbeatEvery`、
`mining.weeklyRank` 與 `stockSystem.leaderboard` 的 `catchup*`、`worldEvents`
的頂層 `announceChannelId` fallback）——**行為全部保留**，只改成選填型別
加註解寫明現況，避免之後有人以為改 config 會生效。

Phase 0 已完成的項目：tsconfig / typecheck script / CI 閘門 / `loadModule` 互通層 /
`getAllFiles` 副檔名過濾 / 446 個 `@ts-check`，另外順帶把執行環境升到 Node 24 LTS。

Phase 1 已完成的項目：`src/types/` 八個型別檔（`client.d.ts` 126 個 collection、
`db/{miningProfile,economy,level,index}`、`command.ts`、`handler.ts`、`mongo.ts`）、
`miningProfile.js` 的兩層型別邊界標註、決定一的兩個配套改動
（`connectDb` fail fast、httpServer 的 503 middleware）。
Phase 2 前半（建置改造）已完成：`tsconfig` 改成輸出到 `dist/` + sourceMap、
`scripts/copyAssets.js` 複製 56 個 JSON 資產、Dockerfile 加 build step 並在 build 後
`npm prune --omit=dev`、CI 的煙霧測試改成跑 `dist/` 版（連 build 一起驗）。
另外修掉一個 `/data` 改成持久化 volume 後才浮現的問題：`calender.json` 是唯讀資產，
原本走 `getDataFile()`（DATA_DIR）會被 seed 一次就凍住，更新 repo 再部署不會生效，
已改成直接讀隨映像帶進來的那份。

Phase 2 後半（葉節點轉換）已完成：`src/constants/*` 4 檔 + `src/utils/` 15 檔轉成
`.ts`，全部寫上真正的參數 / 回傳型別（`strict: false` 下 TS7006 不會報，但轉了不寫
等於沒轉）。連帶：

- **`start:dev` 改成跑 `dist/`**。`src/` 一旦有 `.ts`，`node src/index.js` 就死了
  （Node 不會把副檔名沒寫的 `require("./levelMath")` 對應到 `levelMath.ts`）。選項
  是「加 `tsx` 之類的 require hook 讓 dev 繼續跑 src」或「dev 也跑編譯產物」，取後者：
  dev 與正式用同一個 loader，就不會有「dev 過了、正式掛掉」這種只在其中一邊出現的
  bug。代價是存檔後要等增量編譯，實測首次 11 秒、之後約 3 秒（`incremental: true`）。
- **`tsBuildInfoFile` 一定要指到 `dist/.tsbuildinfo`**。預設會寫在專案根目錄
  （`./tsconfig.tsbuildinfo`），於是「手動 `rm -rf dist` 但快取還在」時 `tsc` 會判定
  沒有檔案變更、一個檔案都不產出、還是 exit 0 —— 實測過，確實會產出空的 `dist/`。
  放進 `dist/` 再加一個 `npm run clean`，刪 dist 就一定連快取一起刪。
- **寫死 `.js` 的目錄掃描規則收斂成一份**：`src/utils/moduleFiles.ts` 的
  `isModuleFile()`，`getAllFiles` / `commandChannelGuard` / `help.js` 共用
  （對應 CLAUDE.md「名稱表只能有一份」）。執行時一律跑 `dist/`，所以它仍然只收 `.js`。
- `resolveChoice()` 寫成 discriminated union 後，抓到 `commands/profile/title.js`
  一處在失敗分支上讀 `.value`（靠 `.filter(Boolean)` 兜著，行為其實正確），改成顯式
  `resolved.ok ? resolved.value : null`。

**刻意留著沒轉的**：`src/utils/logger.js`。它是 `module.exports = logger` 之後又
`module.exports.child = ...`（`export =` 寫不出這個形狀），而且包了一層「pino 沒裝就
退化成 console wrapper」的 fallback —— pino 在 `dependencies` 裡，那層 try/catch 是
純防禦空轉。要轉它得先決定拆不拆 fallback，那是行為變更，依單軸原則另開 PR。

Phase 2 的單元測試已完成：`levelMath` / `parseBetAmount` / `choiceInput` 三個檔案、
24 個 test case，用 Node 內建 `node:test`，沒有引入外部測試框架。`npm test` 從
`exit 1` 變成 build 後真的會跑，CI 也加了一關。測試檔放 `src/**/*.test.ts`（編譯後
`dist/**/*.test.js`，靠 `isModuleFile()` 不會被載入器當成 handler）。

三個測試都做過突變驗證（改壞來源再跑，確認會紅）：`xpForLevel` 的係數 50→60、
百分比上限 100→1000、`filterChoices` 拿掉「輸入含選項」那個方向 —— 各自都有對應的
test case 轉紅，還原後全綠。

### Phase 2.5：打開 `strictNullChecks`（已完成）

進 Phase 3 之前先把 `strictNullChecks` 打開，把 172 個錯誤清到 0（涉及 44 檔）。
分類與修法見 §4.4 的表。重點產出：

- **12 支 service 補上 `@returns` discriminated union**：`theftService.surrender` /
  `revengeDuel` / `placeBounty`、`duelService.acceptDuel`、`tradeService.sellMarket` /
  `getLimitState`、`treasureMapService.useMap`、`eventExchangeService.redeem`、
  `marketplaceService.renewListing`、`marketplaceMailbox.claimMail`、
  `mineService.activateBatchPass`、`warehouseEligibility.checkDailyLimit`、
  `kobo99/fetcher.fetchCycleBooks`、`transferService.precheckTransfer`。
  這一類一次清掉約 80 個錯誤，也是最有價值的那部分 —— 呼叫端從此拿得到正確的成功 / 失敗欄位。
- **config 驅動的資料結構寫出型別**：`QuestDef`（quests.json 的 daily/weekly 條目，
  `morningChannelId` 這種「只有某一筆有」的欄位寫成 optional）、`EligibilityResult`、
  `RawEntry`（kobo99 解析中間態）、`SteamAppData`、`MiningValueRow`、`ClaimCtx`。
- **兩處順手修掉的真缺陷**（行為變更，刻意為之）：
  `tool/deploy-commands.js` 缺 `BOT_TOKEN` / `CLIENT_ID` / `GUILD_ID` 時改成
  `[FATAL]` + `process.exit(1)`（原本會把 `undefined` 塞進 Discord API URL）；
  `reminder/timeParser.js` 的 `cfg.defaultTime` 解析不出來時回
  `{ ok: false, reason: "invalid" }`（原本會 throw TypeError）。
- **一處型別鬆動的 dashboard 聚合**：`economyDashboard.aggregateStockMarket` 原本
  `reduce` 完再 mutate 補 5 個欄位，型別上那 5 個欄位根本不存在（`checkJs: false`
  讓 feature 檔自己不報，錯誤跑到指令層才爆）。改成一個 spread 字面值一次組好。

其餘都是加型別註解、把 `?.` 鏈改寫成 TS 窄得掉的等價形式。每一處都在 `dist/` 上
實測過行為不變（`displayWidth`、`similarity`、`qtyArg` 判定、`claimed` 判定、
`luckBonus` 判定、stock `totals` 欄位都做過新舊逐組比對）。

### Phase 3 第一批：buff 解析鏈（已完成，#826）

`src/features/buff/` 的 `buffResolver` / `buffLabels` / `roleCdPerks` 轉成 `.ts`。

### Phase 3 第二批前置：解掉 `grantCoins` 的循環依賴（已完成，#827）

§2.6 第 2、3 條那兩個循環都卡在 `grantCoins`：`questService` 與
`questAssignmentService` 都在**頂層** `require` 它，所以只有 `grantCoins` 這一側能
延後載入 —— 它靠的是在函式內 lazy require 再包 try/catch：

```js
try {
  const questService = require("../quests/questService");
  ...
} catch (e) {
  // questService 還沒載入或還沒實作就靜默
}
```

那個 `try/catch` 不是在處理任務邏輯的錯誤，是在處理「模組還沒載好」的載入順序問題。
帶著這個形狀轉型別只會把問題原封不動複製進 `.ts`，所以先解掉再轉。

**改法**：照 `events/ready/bossSummonListener.js` 的既有做法，新增
`events/ready/coinQuestListener.js` 訂閱 `coin.delta`，把賭桌任務、股市任務、
遊戲區稱號三個 hook 搬過去，`grantCoins` 從此只負責錢（淨少 70 行）。
`coin.delta` 的 payload 補上 `member` / `username`（見 §6.3）。

**兩點刻意的行為差異**：任務完成寫入與通知從「`grantCoins` 內 `await`」變成
「emit 後非阻塞」（查過全專案沒有呼叫端在 `grantCoins` 之後讀任務狀態）；原本
hook 內失敗是 `catch (e) {}` 完全靜默，現在由 eventBus 接住並印 log。

**可複製的模式**：feature A 的函式裡出現「lazy require feature B + try/catch 吞載入
錯誤」時，幾乎都是循環依賴的症狀，解法是把 B 的那段改成 A 既有事件的訂閱者，
而不是把 require 搬來搬去。

### Phase 3 第二批：`src/features/economy/` 15 檔（已完成，#829）

金幣系統的整個 feature 目錄轉成 `.ts`（3,890 行）。重點：

- **`grantCoins` 用 `export =`**。它是裸函式匯出、約 100 個呼叫端直接 `grantCoins(client, opts)`，
  用 `export default` 會讓每一處都變成 `grantCoins.default(...)` 而靜默失效（§9 風險表第一條）。
  連帶限制：`export =` 不能與其他 export 並存（TS2309），所以 `GrantCoinsOpts` /
  `GrantCoinsResult` 不對外 export，需要具名時呼叫端用 `Parameters<typeof grantCoins>[1]` /
  `Awaited<ReturnType<typeof grantCoins>>`（`transferService` 就是這樣取回 `GrantResult`）。
- **兩個 collection 補上 document interface**：`MarketSale`（市集成交單價樣本）、
  `PendingTransfer`（待收轉帳 / 贈送，以 `kind` 做 discriminated union，
  呼叫端 `if (offer.kind === "coin")` 之後才讀得到 `amount` / `fee`）。
  `UserCoins` 另外補上 `chatBuffer` 的巢狀型別。
- **6 支 service 補上回傳 union**：`transferService.holdTransfer` / `performTransfer`、
  `pendingTransferService.createCoinOffer` / `createItemOffer`、
  `giftService.precheckGift` / `holdGift`（後兩支是 `.js`，用 JSDoc `@returns` 寫，
  否則 `createItemOffer` 無法把 `holdGift` 的失敗支併進自己的 union）。
- **`requireIsoDate()`（`src/utils/isoDate.ts`）**：luxon 的 `toISODate()` 型別是 `string | null`，
  而這個 ISO date 是每日上限 / 日報 / 金流紀錄的鍵，寫進 `null` 會讓每日上限整個失效。
  economy 底下有 8 處用到，收斂成一個 fail-fast 的窄化點，而不是每處各寫一次判斷。
- **驗證補了一層「export 形狀比對」**：轉換前後各跑一次
  `Object.keys(require(mod))` + `typeof`，15 個模組逐一比對。
  實測抓到 `economyDashboard` 的 `KNOWN_SOURCES` / `MARKET_GROUPS` 在改寫
  `module.exports = {...}` 時漏掉 `export` —— `tsc` 不會報（沒有 `@ts-check` 的呼叫端讀它們），
  行為上會變成 `undefined`。這一關之後的轉換都要跑。
- 另外比對了 47 組行為快照（純函式 + 假 collection 的早退路徑），轉換前後完全一致；
  `madge --circular` 從 4 條降到 2 條（降的 2 條是 #827 的功勞），沒有新增。

**刻意沒做的**：`src/features/economy` 底下仍有 `|| {}` 寫法留著沒清（只清掉
`aggregateStockMarket` 裡 `markets.find() || {}` 那一處，因為它擋住型別窄化）。
清防禦寫法是行為變更，依單軸原則不混進轉型別的 PR。

**第二批的教訓（流程面，不是技術面）**：這一批有兩個 session 同時在做，#828 與 #829
轉了同一批檔案，#829 先合併、範圍更大（15 檔 vs 6 檔），#828 整個關掉。兩邊獨立找到
同樣的兩個缺陷（`flushUserBuffer` 的 TypeError、`toISODate()` 的 null），也獨立做出
同樣的 `export =` 判斷 —— 結論是這份計畫書的指引夠明確，但**開工前要先確認沒有別的
session 在同一段上**。

### Phase 3 第三批上半：`src/features/mining/` 的 17 個資料層與工具模組（已完成）

mining 目錄 19 檔共 6,251 行，比 economy 那批大一半，所以拆成兩個 PR：
這一批是 17 個資料層與工具模組（3,572 行），`dungeonService` 與 `mineService`
（2,679 行、67 個型別錯誤，地城與挖礦主流程）留給下半批單獨送審，出事時回滾範圍比較小。

- **沒有 `export =` 地雷**：19 個模組全是 `module.exports = {...}` 物件型匯出，
  不像 economy 的 `grantCoins` 是裸函式，所以一律用具名 `export`。
- **四個「config 沒有、程式卻在讀」的鍵**（tsc 抓出來的，行為上都是一直走 fallback）：
  `dungeon.timezone`（只有 `dungeon.swordBreaker.timezone`）、
  `craft.advancedTrap.blocksPerCraft`（實際走 `tier.blocksPerCraft`）。
  兩處都改成把「一直都是 fallback」寫明白，不再假裝讀得到。
- **`RepairToolKey` 漏了 `magic`**：`defaultProfile` 只建 6 種維修工具，但
  `craft.repairTools` 有 7 種，而 `craftService` 是用 `repair_tools.${tier}` 動態 `$inc`
  ——魔晶維修工具會以新欄位長出來。型別補上 `magic`（選填），`repair_tools` 改成
  「前 6 種必填 + magic 選填」。
- **三個 collection 補上 document interface**：`MineLog`（週排行 / 鑽石播報，90 天 TTL）、
  `DuelGame`（決鬥對局，結算欄位只有 completed 才有）；`MiningProfile` 的
  `pending_appraisal` 補上 `synthetic` / `quality` 兩個後加欄位。
- **8 支 service 補上回傳 union**：`deepMine`、`appraise`、`precheckGift` / `holdGift` /
  `deliverGift`、`createDuel` / `acceptDuel` / `declineDuel`、`craftItem` 與其 8 支分派函式。
- **清掉 6 處 `findOneAndUpdate` 的 `.value || x` 死碼**（§2.8），`duelService` 三處鎖定判定
  改成 `if (!locked)`，語意等價（mongodb v6 回傳文件本身）。
- **兩處把重複的區塊收斂成一支**（純重複，行為不變）：`craftService` 的材料扣帳迴圈
  原本在 8 個 `craftXxx` 裡各複製一份（漏改其中一份就會扣錯欄位），
  `encounterService` 的等級查詢 IIFE 複製了兩份。

**驗收結果**：`tsc` 0 錯、`npm test` 24/24、smoke 5/5、`madge --circular` 維持 2 條沒有新增。
export 形狀比對 19 個模組逐一對照——**這一關又抓到一個**：`craftBossItem` 轉換時多加了
`export`，而轉換前的 `module.exports` 並沒有列它。行為快照比對 1,771 組
（鎖定 `Math.random` / `Date.now`，涵蓋 48 種 profile × 4 個裝備欄位、`normalize` 的 11 種殘缺文件、
賭石三張產出表、突發事件三個主題 × 戰敗過濾、深層礦脈體力邊界），差異全部為 0。

**刻意沒做的**：`|| {}` 防禦寫法只清掉擋住型別窄化的那幾處，其餘留著（同 economy，單軸原則）。

### Phase 3 第三批下半：`dungeonService` + `mineService`（已完成）

地城與挖礦的兩支主流程，2,679 行、67 個 checkJs 錯誤，單獨一個 PR 疊在上半批之上。

- **`$set` 累積物件不能直接用 `MatchKeysAndValues`**：mongodb 的這個型別是 `Readonly` 的，
  但這兩支都是「先累積一個 `set` 物件、沿途改欄位，最後一次 `updateOne`」的寫法，
  直接標上去會變成「不能指派給唯讀屬性」。改成用 `-readonly` 的 mapped type 脫掉唯讀。
- **結果物件組好之後才長欄位**：`enterDungeon` / `enterDungeonHp` / `mine` 都是
  先組一個大物件，再視情況補 `encounter`、`encounterDiamond`、`choiceEvent`、`xpGained`。
  改成「字面量存成 `base`，再用 `typeof base & ResultExtras` 宣告 `result`」——
  後補欄位進得去，其餘欄位仍然維持完整推論，執行期一個鍵都沒多。
- **`ok` 要寫成 `ok: true as const`**：不然物件字面量推成 `boolean`，
  `if (!r.ok) break` 無法收斂，連續挖礦那圈取 `r.qty` / `r.ore` 全都報「屬性不存在」。
  `mine` 與 `enterDungeon` 的所有回傳都加上，變成真正的可辨識聯集。
- **JSDoc `@returns` 轉檔後會失效**：`activateBatchPass` 原本靠 JSDoc 宣告三支聯集，
  `.js` 的按鈕處理器（有 `@ts-check`）吃得到；轉成 `.ts` 之後 JSDoc 被忽略、
  推論出的 `ok` 又是 `boolean`，處理器立刻報 `result.expiresAt` 可能是 undefined。
  改成真正的 TS 型別 `ActivateBatchPassResult`。**轉檔時要順手檢查 `@returns` 有沒有漏接。**
- **一處重複收斂**：四支 `getXxxRepairCost` 共用同一份配方材料換算與 `RepairCost` 型別。

**驗收結果**：`tsc` 0 錯、`npm test` 24/24、smoke 5/5、`madge --circular` 維持 2 條。
export 形狀比對 21 個模組全數一致。行為快照比對擴充到 1,907 組
（新增體力回復 / 體力藥水 / 玩家攻擊力 / 四種裝備修復成本 / 折扣換算 / 通行證生效判定），
差異全部為 0。

### Phase 3 第四批：`src/features/fishing/` 全部 6 個模組（已完成）

釣魚 + 烹飪 + 食物倉庫，2,412 行、71 個 checkJs 錯誤。整個資料夾一次轉完，沒有拆 PR：
`fishService` 的回傳型別整個長在 `cookView` / `foodBagView` 上，view 留著當 `.js`
等於把剛宣告好的聯集又退化成 `any`（同第一批 buff 解析鏈的理由）。

- **`ActiveFoodBuff.type` 的聯集漏了四種**：Phase 1 寫的型別只有 5 種，但 config 的食譜
  實際用到 9 種（`dungeon_def` / `dungeon_hp_max` / `fish_haste` / `farm_yield`），
  而 `cookService` 的 `getFoodDefBonus` / `getFoodHpMaxBonus` / `getFoodFishingCdBonus` /
  `getFoodFarmYieldBonus` 一直在讀它們。抽成 `FoodBuffType` 並補齊；`applyFoodInstances`
  寫入的 `recipeId` / `useCoal` 兩個欄位型別也漏了，一併補成選填。
  **這就是 §2.4「硬寫出來的 interface 會是猜的」那個風險的實例**——型別看起來有，其實少了一半。
- **config 的 JSON 推導不出 union，而且形狀不齊**：`recipes[].buff.type` 推成 `string`、
  `nonFishCatch.junk[]` 沒有 `material`（只有 treasure 有）、`locations` / `rods` / `fish`
  各自的欄位在不同項目間不一致。宣告了 `CookRecipe` / `FoodBuffDef` / `NonFishDef` /
  `LocationDef` / `RodDef` / `FishDef` / `RareDropDef` 七個介面，並把 cast 集中成
  `recipeTable()` / `locationsCfg()` / `fishDefs()` / `rareItemDropsCfg()` 四支 helper，
  不讓 command / view / handler 各自 cast 一份。
- **`FishLog` 補上 document interface**（第 9 個），`client.fishLogsCollection` 從
  `Collection<Document>` 收斂成 `Collection<FishLog>`。
- **8 支 service 補上回傳 union**：`fish`（4 種失敗 + 共用成功欄位 + 非魚物 / 釣到魚兩組
  後補欄位）、`fishBatch`、`cook`、`useFood` / `useFoodPortions` / `applyFoodInstances`
  共用的 `UseFoodResult`、`useCdTicket`、`toggleRareBaitAuto`。
- **`buildErrorView(reason)` 其實是選填的**：`handleFoodBagButton` 的 catch-all 呼叫時
  一個參數都沒給（`foodBagView.buildErrorView()`），tsc 立刻報 TS2554。這是轉檔才看得到的
  真實呼叫，不是推論——改成 `reason?: string`（行為等價：走最後的通用訊息）。
- **`buffShortDesc` 的 `+NaN%` 路徑當時刻意沒修**：呼叫端是 `buffShortDesc(buffDef?.type,
  buffDef?.value)`，食譜沒有 `buff` 時 value 是 undefined，輸出會是「打工收入 +NaN%」。
  這一批只做轉換，所以用 `value as number` 把原行為留著並在原地註明。
  **後續追查時發現同一支還有更嚴重的問題，已另開 PR 修掉，見下一節。**

**驗收結果**：`tsc` 0 錯、`npm test` 24/24、smoke 5/5（111 指令檔 / 88 註冊 / 193 handler
與轉換前一致）、`madge --circular` 維持 2 條沒有新增。export 形狀比對 6 個模組逐一對照全數
一致（`applyFoodInstances` 原本就沒有 export，轉檔時一度多加了 `export`，比對當場抓到）。
行為快照比對 2,046 組（鎖定 `Math.random` / `Date`，涵蓋 12 種 profile × 4 個釣點 × 3 種等級的
單次釣魚、6 種情境 × 2 釣點 × 2 批量的連續釣魚、所有食譜 × 普通/煤炭 × 4 種份數的烹飪、
10 種 buff 型別 × 8 種資料形狀的加成換算、新鮮度 12 個時間邊界 × 煤炭倍率、
以及 9 支 view 函式的完整元件樹），差異全部為 0。

**一個比對上的坑**（之後幾批都會遇到）：舊版把 `buffResolver` / `worldEventService` 寫成
「函式內 lazy require」，轉成 `.ts` 的頂層 import 之後，`bson` 在載入時呼叫的那一次
`Math.random`（ObjectId 的 `PROCESS_UNIQUE`）就從「第一次釣魚的中途」移到了「模組載入時」，
害整條亂數序列錯開一格，看起來像行為變了。實際執行時 mongodb 早就載好了，不影響；
**比對 harness 要先把這些模組載起來再設種子**。

**刻意沒做的**：`|| {}` 防禦寫法沒有整批清（同 economy / mining，單軸原則）。本批淨 +3 處，
都在上面那四支 config 取用 helper 裡，等於把散在各處的同一個寫法收斂成四個點。

### 附帶修正：食物效果的中文標籤收斂成一份（另一個 PR）

查 fishing 那批留下的 `+NaN%` 時，發現同一支函式有個更嚴重、而且**當下就在線上發生**的問題：
同一張「buff 類型 → 中文說明」的表被複製了三份，其中一份停在 6 種、漏掉三種。

| 位置 | 涵蓋的類型 | 狀況 |
|---|---:|---|
| `cookService.describeFoodBuff` | 9 | 完整 |
| `cookView.describeBuff` | 9 | 完整（且 `buff.label` 優先） |
| `foodBagView.buffShortDesc` | **6** | **漏 `dungeon_def` / `dungeon_hp_max` / `fish_haste`** |

漏掉的三種在 config 裡真的有食譜在用（章魚鎧甲鍋 / 燉肉鍋 / 順風魚粥），而
`buildUseSuccessView` 與 `buildOverwriteConfirmView` 這兩個畫面呼叫 `buffShortDesc` 時
**沒有 `label ||` 的擋板**（它們讀的是 `active_food_buffs` 的 buff，不是 config 的食譜），
所以玩家吃完這三種食物會看到「✨ **效果**：`dungeon_def`」，覆蓋確認畫面會看到
「目前生效：・`fish_haste`（剩 3 次）」——直接把英文 key 印給玩家，違反 CLAUDE.md UX #9。
`shop/backpackView.js` 也呼叫同一支，只是它有 `label ||` 所以還沒爆。

這正是 CLAUDE.md「**名稱表只能有一份**」那條規則講的情形：三份裡一定有一份會漏更新。
修法是把表抽成 `cookService.foodBuffValueDesc(type, value)`，三個呼叫端一律委派，
並補一支單元測試——**從 config 實際用到的 buff 類型反推**，任何新增類型忘了加中文標籤就會紅。
認不得的 type 也不再 fallback 印 key，改回「未知的食物效果」。

輸出差異 238 處，逐一分類後全部落在四類預期內（英文 key → 中文 139、`NaN` → 0 共 13、
認不得的 type → 未知的食物效果 63、「釣魚成功率」統一補上「・稀有度提升」23），
無法歸類的 0 處。單元測試檔案數因此從 3 變成 4（29 個 test case）。

### 第五批：公會系統（已完成）

**PR**：#838（service 15 檔）→ #839（view 3 檔）。拆兩個是因為 service 的回傳聯集要先定好，
view 才有東西可以吃；兩個 PR 都各自跑完整驗收後才合併。

**Phase 1 收尾**：補齊 10 個公會 collection 的 document interface（`src/types/db/guildClub.ts`），
`client.*` 的 10 個 `Collection<Document>` 全部收斂。欄位聯集是拿 config 與 repo 裡每一處
`$set` / `$inc` 逐一對過才寫的，沒有信既有型別（fishing 那批的教訓）。

**service（#838，15 檔）**：`guildClubService` / `guildClubMembership` / `guildClubQuest` /
`guildClubChat` / `guildClubDm` / `guildClubContribution` / `guildClubAnnouncer` /
`buildingService` / `banquetService` / `forgeService`，以及 `warehouse/` 下的
`warehouseSettings` / `warehouseEligibility` / `warehouseSettingsService` /
`warehouseService` / `guildWarehouseListingService`。

- `buildingService` 的 buff 回傳改成具名的 `BuildingBuffs` interface，順手把
  `mining/mineService` 與 `fishing/cookService` 裡 6 處
  `type BuildingBuffs = Awaited<ReturnType<...>>` 的權宜寫法拿掉。
- config 物件一律在模組內 cast 一次（`as unknown as BuildingsCfg`），不要為了讓 JSON
  推論過而把欄位型別放寬成 `Record<string, number>`——JSON 推論出來的是逐條的 literal union，
  放寬欄位只會把問題推到呼叫端。

**附帶修正（#838）**：`upgradeBuilding()` 在建築已滿級時回的是
`{ ok: false, reason: "insufficient_resources" }` 而且 `lacks` 是 `undefined`，
`handleGuildExpansionButton` 的 `result.lacks.map(...)` 會直接 TypeError，玩家只看到
「系統錯誤」——即使那支 handler 本來就有 `max_level_reached` 分支會畫出「🏆 已達最高等級」。
改成原樣往上傳。行為快照比對正好把這一條抓出來：

```
< upgrade/mine4-maxed => {"ok":false,"reason":"insufficient_resources"}
> upgrade/mine4-maxed => {"ok":false,"reason":"max_level_reached","current":3}
```

**view（#839，3 檔約 2,700 行）**：`guildClubView` / `expansionView` /
`warehouse/warehouseView`。手法是 `git mv` 之後只修 `tsc` 報的點，函式本體維持原樣。

- **把 `.js` 改名成 `.ts` 會先撞 TS6200**（"Definitions conflict with those in another file"）：
  沒有頂層 `import` / `export` 的檔案在 TS 眼中是 script 不是 module，頂層 `const` 會在
  全域互相撞名。先把檔頭的 `require` 與檔尾的 `module.exports` 改成 ES module 語法再修其他的。
- 改檔頭時要小心**函式體內的 lazy `require` 不能一起被改成 `import`**（TS1232）：
  `guildClubView` 裡那個 `require("./warehouse/warehouseView")` 是刻意拿來斷
  `guildClubView ↔ warehouseView` 循環的，要留著。
- `new ActionRowBuilder()` 補泛型、未標註的 `const x = []` 補元素型別，
  `buildWarehouseContainer` 的參數補完整型別（`todayItemsTaken = []` 原本被推成 `never[]`）。

**附帶修正（#839）**：`guildClubView` 自己養了一份只有 6 種的 buff 名稱表，其餘走
`` `${b.type}: ${b.value}` `` fallback，會把 `mining_qty_bonus` 這種 key 直接印給玩家看
（CLAUDE.md #9：名稱表只能有一份）。改成一律走 `buff/buffLabels.formatBuff`，
連帶 4 條文案變化（挖礦每次數量 +1 → 挖礦額外產出 +1 個、打工收入 +10% → 打工金幣 ×1.10、
世界王攻擊力 → 世界王攻擊、挖礦 luck +5%（吃 luckCap）→ 挖礦幸運 +5%）。
**這已經是第三批出現「同一張名稱表複製多份、其中一份漏更新」的 bug**（economy、fishing、
guild_club），轉每一批時都值得先 grep 一次有沒有本地名稱表。

**驗收結果**：兩個 PR 都是 `tsc` 0 錯、`npm test` 29/29、smoke 5/5
（111 指令檔 / 88 註冊 / 193 handler 與轉換前一致）、`madge --circular` 維持 2 條沒有新增。
export 形狀 18 個模組逐一比對全數一致（`forgeService.ensureRecipeUnlocked` 轉檔時
多 export 了一個，比對當場抓到）。行為快照比對：service 批 1,708 組
（1,558 組純函式 + 150 組走假 collection 的非同步流程），view 批 374 組
（48 種 `buildInfoContainer` 情境、倉庫 6 種分頁 × 權限 × 已領取、24 種倉庫錯誤碼、
14 種上架錯誤碼、5 種宴會菜單、6 種建築），差異全部只有上面兩個刻意的修正。

**假 collection 的坑**：`clone()` 用 `JSON.parse(JSON.stringify())` 會把 `Date` 變成字串，
讀取端 `.getTime()` 當場爆。改用 `structuredClone`。

### 第六批：股市系統（已完成）

**PR**：#841（20 檔一次轉完，約 3,800 行）。這批沒有拆兩個 PR——service 與 view 的邊界
在 `stockKingView` 那裡是互相咬合的（`myReigns` 的回傳要改成聯集，view 才收斂得掉
`lastWeek`），拆開的話上半批自己不會是 `tsc` 零錯。

**service（17 檔）**：`tradeService` / `shortService` / `portfolioService` / `priceEngine` /
`stockTax` / `treasuryService` / `dividendService` / `eventEngine` / `delistService` /
`triggerService` / `insiderService` / `leaderboardService` / `stockKingService` /
`volumeService` / `seedService` / `symbolInput` / `symbolOptions`。
**view / 繪圖（3 檔）**：`chartRenderer` / `chartView` / `stockKingView`。

**Phase 1 收尾**：新增 `src/types/db/stock.ts`，補齊 11 個股市 collection 的 document
interface，`client.d.ts` 原本的 11 個 `Collection<Document>` 全部收斂。欄位是拿
`config/stocks.json`、`config/stockEvents.json` 與 repo 裡每一處 `$set` / `$inc` /
`insertOne` 逐一對過寫的，**包含不在本批範圍內的寫入端**（`marketScheduler`、
`stockEventAdmin`、`stockWeeklyRank`、`httpServer/stocksApi`）——`StockMarket` 的
`pendingImpactShares` / `openedAt` / `sentimentUpdatedAt` 這三個欄位只有 `marketScheduler`
在寫，只看 `features/stock/` 會漏掉。

**這一批學到的**：

- **`StockTransactions` 不要拆成逐 side 的聯集**。買有 `totalCost`、賣有 `proceeds` 與兩種稅、
  融券有 `collateral`、配息有 `payout`，看起來很適合拆聯集，但排行榜與量能統計都是用
  `$group` 一次掃全部 side，拆了只會讓那些 aggregate 每次都要先 narrow 一輪。全部宣告成
  選填、在註解裡寫清楚哪個 side 有哪些欄位，比較實際。
- **`channel.isTextBased()` 窄化之後還是不能 `.send()`**：narrow 的結果含
  `PartialGroupDMChannel`，它沒有 `send`。沿用 guild_club 的 `as SendableChannels`。
- **「兩者同進同出」的回傳值要寫成聯集，判斷式才能挑對欄位**。`myReigns` 原本回
  `{ reigns: number; lastWeek: Date | null }`，view 用 `mine.reigns ?` 分支，`reigns: number`
  不是字面量所以窄化不了、`lastWeek` 永遠是 `Date | null`。改成
  `{ reigns: 0; lastWeek: null } | { reigns: number; lastWeek: Date }` 並讓 view 改判
  `mine.lastWeek`，型別與實際不變量才對得起來。
- **行為快照要連 PNG 一起比**：`chartRenderer` 三支都回 Buffer，逐位元組比對太脆弱
  （字體版本一變就全紅），比 buffer 長度 + 前 16 bytes 就足以抓到「畫錯尺寸 / 走錯分支」。

**附帶修正（#841）**：

1. **停損 / 停利掃描跨 guild 取錯報價**。`triggerService.runScan` 的報價表 key 成 `symbol`，
   兩個 guild 同時有同一支股票的受監視部位時，後掃到的 guild 會蓋掉前一個，前者的停損
   就拿別人 guild 的價格去判斷 → 該成交的永遠不成交。改成 key 成 `guildId|symbol`。
   （對照組：`shortService.runMarginScan` 的 `marketCache` 本來就有帶 guildId，
   同一個檔案裡兩種寫法並存了一段時間都沒被發現。）
2. **中文名含「股」的股票被切斷**。`symbolInput.cleanupInput` 把「股」單獨列進
   `STATUS_TAGS` 整串剝掉，`CBPP`「嗶特控股」會被切成「嗶特控」，只剩
   `name.startsWith(input)` 的 35 分 fallback 勉強命中；再上市一支名字相近的新股就會
   變成同分歧義而回「找不到」。改成用 `/\d+\s*股/` 只剝「100 股」這種數量尾巴。
   這條是 CLAUDE.md UX #10。

**驗收結果**：`tsc` 0 錯、`npm test` 33/33（新增 4 個 test case：3 個 `symbolInput` 貼上解析
＋ 1 個跨 guild 停損回歸測試，還原成舊 key 會紅）、smoke 5/5（111 指令檔 / 88 註冊 /
193 handler 與轉換前一致）、`madge --circular` 維持 2 條沒有新增。export 形狀 20 個模組
95 個 export 逐一比對全數一致。行為快照 506 組逐組 diff（買賣 / 融券開倉回補 / 斷頭與
到期掃描 / 配息派發與 DM / 下市整理與換股補位 / 停損停利掃描 / 內線 / 突發事件 /
國庫稅金 / 排行榜與名人堂 / autocomplete 選單 / K 線與走勢圖），差異只有上面第 2 點
刻意改掉的 2 行 `cleanupInput` 輸出。

### 第七批：地下城與魔王（已完成）

**PR**：#843（`features/dungeon` 6 檔）→ #844（`features/boss` service 10 檔）→
#845（`features/boss` view 4 檔）。boss 拆成兩個 PR 是因為 service 層自己就能 `tsc` 零錯，
view 層則是 1,460 行的 `bossView` 一支占掉大半，分開比較好看。

**#843 `features/dungeon`（6 檔）**：`battleEngine`（444 行，純戰鬥引擎）/ `floorService` /
`hpService` / `choiceEventService` / `swordBreakService` / `equipDurabilityView`。
新增 `src/types/db/dungeon.ts`（`SwordBreakDoc`），`MiningProfile` 補上
`AutoPotionTierPref`、`legendary_sword_breaks`、`active_undead_buff`。

**#844 `features/boss` service（10 檔）**：`bossEngine`（1,549 行）/ `bossSummon` /
`bossItems` / `bossBars` / `bossSkills` / `bossPlayerStats` / `bossRewards` /
`bossSettlement` / `bossPlayerEvents` / `bossSpawnWindow`。新增
`src/types/db/boss.ts`，涵蓋 BossEvents / BossDamageLogs / BossPlayerStats /
BossSummonState 四個 collection。順便抽出三支共用模組：`bossText`（第 4 份重複的 `fmt`）、
`bossSkillDefs`（解循環用）、`bossTypes`（結算型別放在 `bossEngine` 之外，下游不用反向
import 上游），以及 `src/utils/mongoDoc.ts` 的 `resultDoc`（driver v6 的
`findOneAndUpdate` 相容轉換原本散在九個地方）。

**#845 `features/boss` view（4 檔）**：`bossView`（1,460 行）/ `bossTreasure` /
`bossAnnouncer` / `bossBoard`。新增 `BossTreasure` 與 `CounterDoc` 兩個 document 型別。

**這一批學到的**：

- **`.catch(() => [])` 會污染整條鏈的元素型別**。裸的 `[]` 推成 `never[]`，
  `WithId<T>[] | never[]` 讓元素存取變成 `never`，而且錯誤訊息完全不提 `catch`。
  `bossPlayerStats` 7 處、`bossEngine` 5 處都要寫成 `.catch(() => [] as WithId<T>[])`。
- **MongoDB 的 `$type: "number"` 驅動型別吃不下**。它是 int / long / double 的別名，
  驅動的 `BSONType` 只列個別名稱。要 `as unknown as Filter<T>["欄位"]` 並寫明原因。
- **`{ $in: [0, null] }` 打在必填欄位上也是同一招**。這種條件是為了相容「功能上線前、
  沒有這個欄位」的舊文件，型別上卻是 `number`。
- **物件字面量的 `ok` 在 return 位置會被放寬成 `boolean`**。`applyAttack` 這種回傳好幾種
  成功 / 失敗形狀的函式，`Extract<R, { ok: true }>` 會直接變成 `never`。每一條 return
  的 `ok` 都要寫 `ok: true as const` / `ok: false as const`。
- **窄化不會傳遞到「屬性存取」**。`if ((p.status.poison?.turns ?? 0) > 0)` 之後
  `p.status.poison.turns -= 1` 還是會報錯，而且 `?? 0` 其實改掉了語意
  （`undefined <= 0` 在 JS 是 `false`）。一律 hoist 成 local const 再判斷。
- **行為快照的假資料要對著真正的查詢條件做**。`forecast` 的 `windowRows` 查詢帶
  `user_id: { $ne: null }`，我的假 collection 不管 filter，於是「補上 `user_id == null`
  的防衛」在快照裡看起來像行為變了。假文件要補齊真查詢會過濾掉的欄位。

**附帶修正**：

1. **置頂「魔王即時戰況看板」從來沒有成功畫出來過（#845）**。`bossBoard.render()` 呼叫
   `hpBar(...)`，但這個檔案 import 進來的是 `hpBlock`，模組裡根本沒有 `hpBar` 這個名字。
   每次重繪都丟 `ReferenceError`，被 `doRefresh` 最外層的 `try/catch` 吞掉，只在 log
   留下一行 `[BOSS] board refresh failed: hpBar is not defined`。改成呼叫原本就 import
   進來的 `hpBlock(b)`。**這是 .js 時期不可能被 `tsc` 以外的東西抓到的錯**——
   語法合法、執行到才爆、而且爆了還被吞。
2. **`/工坊` 在沒裝備盾牌時印出 `🛡️ null`（#843）**。`workshopView` 自己複製了一份
   `weaponLabel` / `shieldLabel`，其中 `shieldLabel` 的 fallback 漏寫。改成共用
   `equipDurabilityView` 的那一份（fallback 回 `—`）。這正是 CLAUDE.md UX #9
   「名稱表只能有一份」那條反覆出現的 bug。
3. **`BossSummonStateDoc.pending_spawn` 的欄位名跟程式對不上（#844）**。型別寫
   `noticed`，程式寫的是 `notified`，而且還多一個 `contributor_count`。

**驗收結果**：`tsc` 0 錯、`npm test` 33/33、smoke 5/5、`madge --circular` **2 → 1**。
export 形狀逐一比對：#843 只多了刻意新增的兩個 export，#844 只有 `rallyLabel`
從 `bossSkills` 內部移到 `bossBars` 匯出，#845 完全相同。行為快照：#843 共 43,176 行
（108 場模擬戰鬥 × 盾 / 寵物 / mini-BOSS / HP 組合、所有樓層解鎖組合、耐久警示文案、
週界邊界、選擇事件）逐字相同；#844 共 158 組（血條數學、技能狀態與決戰階段、出沒時段、
道具、戰力預測、破條與號角結算）逐字相同；#845 共 82 組 `ContainerBuilder.toJSON()`
（攻擊 13 種分支、連擊 5 種中斷原因、戰況面板 5 種組合、體力藥水、討伐道具、封魔彈藥、
結算 4 種勝敗組合、個人戰績、戰力報告、召喚進度 11 種狀態）逐字相同。

### 第八批：市集與盜賊（已完成）

**PR**：#847（`features/marketplace` 5 檔）→ #848（`features/theft` 4 檔）。這一批是當初
刻意排到最後的「錯誤最多」那兩個資料夾：`theftService.js` 54 個、`marketplaceService.js`
38 個，是基準線清單的第 1 名與第 5 名。

**#847 `features/marketplace`（5 檔，2,980 行）**：`marketplaceService`（2,061 行）/
`marketplaceView`（862 行）/ `listingConfirm`（632 行）/ `itemAccess` / `marketplaceMailbox`。
新增 `src/types/db/marketplace.ts`（`MarketListing`、`MarketplaceMail`）。

**#848 `features/theft`（4 檔，2,531 行）**：`theftService`（1,658 行）/ `theftView`（660 行）/
`theftProfile` / `theftBoard`。新增 `src/types/db/theft.ts`（`WantedDoc`、`TheftProfileDoc`、
`TheftLogDoc`）。

**這一批學到的**：

- **一個 collection 存八種 listing_type 時不要拆聯集**。`MarketListings` 的寄賣 / 以物易物 /
  求購 / 拍賣 / 團購 / 收購 / 交換 / 公會寄售欄位各異，但到期排程、我的攤位、瀏覽都是
  一次掃全部型別，拆了只會讓每個迴圈都得先 narrow。全部選填 + 逐欄註解「哪個 type 有」
  比較實際（與 stock 那批 `StockTransactions` 同一個結論）。
- **`Parameters<typeof fn>[1]` 讓 pending 狀態不用手抄一份參數型別**。`listingConfirm` 的
  待確認卡片原本把六種上架參數各複製一份；改成以 `kind` 為判別子的聯集 + 從 service 簽章
  取出 `params`，`callCreate` 一個 switch 就能同時窄化 `params` 與回傳。
- **`const p = pending.params` 會破壞窄化**。在 `switch` 之前先解構出來，TS 就不再把
  `p` 跟 `pending.kind` 綁在一起。要在每個 branch 內部才讀 `pending.params`。
- **`Extract<Union, { 欄位: number }>` 在來源有 `as const` 以外的字面量時會變成 `never`**。
  `CreateBulkSuccess` 改成直接從那支 service 的 `ReturnType` 取 `{ ok: true }`。
- **`tsc --noEmit` 會吃 `dist/.tsbuildinfo` 的快取**。theft 那半批 `--noEmit` 0 錯、
  `npm run build`（前面有 `clean`）卻抓到一個 `.catch(() => [])` 的 `never[]` 污染。
  **每批收尾要跑完整的 `npm run build`，不能只信 `--noEmit`。**

**附帶修正**：

1. **物物交換託管不足時印出 `undefined`（#847）**。swap 的待確認狀態沒有頂層 `qty`，
   失敗訊息卻寫 `無法託管 ${pending.qty} 個`。改讀 `params.giveQty`。
2. **`buildConfirmView` 對缺欄位的 listing 會丟 TypeError（#847）**。`price` / `pay_coin`
   是選填欄位，非該型別的 listing 讀到 undefined 就爆。改成顯示 0。
3. **兩段永遠走不到的死碼（#847）**：`fmtErr` 的 `case "bulk_limit"`（service 從來只回
   `too_many`）與重複的 `case "no_want_item"`。
4. **報案壞事件的三個後續選擇沒檢查 `disabled`（#848）**。報警抓賊偵探 / 跟賭徒賭 /
   抓錯人都直接把 service 回傳丟進 view，系統關閉時 `win` 是 undefined，會被當成失敗
   印出「被搜刮 undefined 幣」。補上與「追上去逮他」一致的錯誤 Container。
5. **清掉 21 處 `res?.value || res`**（marketplaceService 14、theftService 7）。

**驗收結果**：`tsc` 0 錯、`npm test` 33/33、smoke 5/5、`madge --circular` 維持 2 條沒有新增。
export 形狀逐一比對：#847 只多了刻意從 service / view 抽到 `itemAccess` 的
`resolveListingItem` / `resolveListingPayItem`（原本三個檔案各有一份），#848 完全相同。
行為快照：#847 約 1,000 組，差異全部確認為良性（modal customId 的隨機 token、
`normalizeType` 對未知型別從回傳原值改成 `null`、非拍賣 fixture 的 `minNextBid`
`undefined → 0`、上面第 2 點原本會 throw 的路徑）；#848 共 11,757 行輸出
（偷竊 13 種分支、追捕 8 種、自首 6 種、報案 5 分級 × 5 情境、逃亡各路線與逾時、
通緝榜與治安基金、所有 view container）逐字節相同。

**Phase 3 驗收**：計畫列的 8 批核心 service 全部完成。`features/` 底下還有 40 個資料夾
是 `.js`（最大宗：`casino` 70 檔 12,213 行、`shop` 13 檔、`leaderboard` 17 檔、
`quests` 14 檔），但那些是 Phase 4／5 的範圍（view 與指令層為主），不在 Phase 3 的
「會影響玩家財產的業務邏輯」清單裡。

下一步：Phase 4（view 層）。

---

### Phase 4 第一批：賭場系統（已完成）

**PR**：#850 → #851 → #852 → #853 → #854 → #855 → #856，七個 PR 把 `features/casino`
70 檔 12,213 行全部轉完。拆批的軸是「遊戲種類」而不是「檔案數」：每個 PR 都是一組
可以在 Discord 上獨立實測的指令，出事時回滾範圍剛好等於一款遊戲。

| PR | 範圍 | 檔數 |
|---|---|---:|
| #850 | 共用工具（`gameLabels` / `replay` / `notifyAbandon` / `casinoEmbed`）+ 21 點 / 百家樂 / 賭場德州 + `poker/deck` `poker/hand` | 13 |
| #851 | 德州撲克 `engine` / `service` / `renderer` | 3 |
| #852 | 骰寶 / 輪盤 / 拉霸 / 幸運轉盤 / 魚蝦蟹 / 射龍門 / 彈珠台 | 16 |
| #853 | 踩地雷 / 爬塔 / HI-LO / 刮刮樂 / 尋寶 / 火箭 | 13 |
| #854 | 賓果 / 賓果大廳 / 賽馬 / 紅包 / 俄羅斯輪盤 | 13 |
| #855 | 大樂透的號碼 / 開獎 / 包牌 / 排程 / 派彩 / 票券 | 6 |
| #856 | 大樂透的開獎流程 / 公告 / 里程碑 / 期中提醒 / 訂閱 | 6 |

**Phase 1 收尾**：新增 `src/types/db/casino.ts`，這一批一口氣把 22 個賭場 collection
從 `Collection<Document>` 收斂成實際的 document 型別（有 document interface 的
collection 從 9 個變成 63 個）。

**牌局 doc 的通用寫法**：一律是「引擎 state ＋ Discord 綁定欄位」組出來
（`CasinoGameBase & XxxState & { status / result 多一支清理用的值 }`），不另抄一份引擎
欄位——抄的那一份一定會跟引擎漂移。多人遊戲（紅包 / 俄羅斯輪盤 / 賓果大廳 / 賽馬）
沒有單一 `userId`，不吃 `CasinoGameBase`，主辦是 `hostUserId`。

**這一批學到的**：

- **對聯集做 `Omit` 會把判別子弄不見**。`CasinoHoldemGameDoc` 一開始寫成
  `Omit<聯集, "status">`，聯集當場塌成共通欄位，`result === "fold"` 也就窄不掉
  `playerScore` / `dealerScore`。要寫成「逐支加上 status」的聯集。
- **「同進同出」的欄位要寫成聯集**（延續股市那批的結論，火箭這邊是第二個實例）：
  `CrashState` 的 `result` 與 `cashoutAt` 只有收手才同時存在，寫成
  `{ status: "playing"; result: null; cashoutAt: null } | { status: "settled"; result: "cashout"; cashoutAt: number } | …`，
  `settleHeadline` 的收手分支才拿得到 `number`，不必補一個會改掉語意的 `?? 0`。
- **同一個時間欄位在記憶體與 DB 裡型別不同時，收斂成一支轉換函式**。火箭的
  `startedAt` / `bustAt` 開局當下是 epoch ms、存進 DB 之後是 `Date`，原本散在三個地方
  各自 `instanceof Date` 判一次，收斂成引擎的 `msOf()` 三邊共用。
- **`Number.isInteger(x)` 不是 type guard**：`x` 是 `unknown` / `number | undefined` 時，
  過了這個判斷 TS 仍然不讓你拿去做算術，要先 `typeof x === "number" &&`。
  賓果的 `ballsDrawn` 與樂透的 `drawHour` 都踩到。
- **doc 型別是聯集時 `$set` 會吃不下**：驅動的 `$set` 要求整包落在聯集的其中一支，
  但「`result` 與 `cashoutAt` 同進同出」這個相關性只有執行期成立。把整包 `$set` 用
  `as MatchKeysAndValues<T>` 轉型並在註解寫明相關性，不要為了過型別去改 doc 型別。
- **算圖腳本要自己 `process.exit(0)`**：繪圖的 worker thread 會一直撐著 event loop，
  驗證腳本印完結果不會自己結束，看起來像「算圖卡住」。這一批有兩次背景工作被當成
  當掉而殺掉，加上 `process.exit(0)` 之後每支都 2 秒內跑完。
- **容器裡算圖會被 proxy 擋掉 emoji CDN**（`cdn.jsdelivr.net` HTTP 403），但產出仍然
  是合法的 PNG / GIF，不影響「算得出來」這件事的驗證。

**附帶修正**（每一條都是轉檔時 tsc 指出來、或比對名稱表時發現的）：

1. **`notifyAbandon` 的中文名稱表只列了 12 款遊戲**（#850）。拉霸 / 彈珠台 / 賓果等
   沒列到的會把英文 key 直接印在清理 DM 裡。照 CLAUDE.md #9 改成共用
   `gameShortLabel()`，連帶三款文案修正（二十一點 → 21點、猜大小 → HiLo、
   德州撲克 → 賭場德州，最後那個原本標錯，那是賭場德州撲克不是德州撲克）。
2. **`refreshTableMessage` 沒擋 `messageId` 為 null**（#851）。開桌是「先建 doc 再回填
   messageId」，中途被 refresh 就會 `messages.fetch(null)`——那不是「找不到訊息」而是
   **回傳整個 Collection**（truthy），接著 `msg.edit` 丟 TypeError 被吞成一行 log。
3. **射龍門開局的重抽迴圈第一圈就 break 會留下未賦值的柱牌**（#852）。實際走不到
   （2 副牌、上限 50 次重抽），但型別上擋不住，改成「第一組柱先抽再進迴圈」。
4. **包牌吃不下全形逗號**（#855，玩家會遇到的）。`validateNumbers` 與
   `validateWheelingNumbers` 各抄了一份分隔符表，包牌那份把全形「，」誤寫成第二個
   半形逗號，於是用全形逗號貼號碼時整串被當成一個 token，玩家看到
   「包牌需要選超過 6 個號碼(目前 1 個)」。兩份收斂成一份 `TOKEN_SEPARATORS`
   ——**這是第四批出現「同一張表複製多份、其中一份漏更新」的 bug**。
5. **派彩收回漏寫 `date` 欄位**（#856）。`reversePayouts` 寫 `payout_reversal` 交易
   紀錄時沒有 `date`，而每日金流的聚合是以 `date` 分群的，這筆收回不會被算進當天金流。
6. **對「號碼無法還原」的期重發公告會整則發不出去**（#856）。`/lotteryadmin re-announce`
   可以直接對就地結算但號碼反推失敗的期重發，此時 `winningNumbers` 是 `null`，
   公告內文的 `.join()` 當場丟例外。改成印「未能還原」。
7. **三段死碼**（#851）：撲克 renderer 判 `status === "abandoned"`（撲克從來不寫這個值）、
   `buildActionButtons` 算完 `isMyTurn` 之後 `void isMyTurn`、
   `applyPlayerAction` / `autoActOnTimeout` 恆為真的 `beforeStatus !== "settled"`。
8. **清掉 17 處 `res?.value || res`**（§11 第 10 條），其中 #854 的 6 處與 #856 的 7 處
   都在 atomic claim 的路徑上（紅包關閉、輪盤開始 / 退款、賽馬開始 / 取消 / 放棄、
   大廳開獎、里程碑播報、期中提醒、開獎鎖期）。
9. **`bingoHall/service` 讀了一個不存在的 config 鍵**（`cfg().buyOptions`，#854），
   而且 `buildBuyMessage` 根本沒用它，兩端一起拿掉。
10. **訂閱扣款的 `nextDrawId: newStatus === "active" ? null : null`**（#856）兩邊都是
    `null`，化簡成 `null`。

**順帶修掉的測試不穩定**（#852 的 CI 紅燈）：`stock/triggerService.test.ts` 的
「停損用該部位所屬 guild 的報價」那題會在台北時間 21:00 之後必定失敗——`runScan` 第一關是
`isMarketOpen()`，它讀系統時鐘，收盤後整筆跳過、`scanned` 變 0。測試要驗的是報價表的 key
不是交易時段，所以改成在測試期間把 `stockSystem` 的時段放成全天（`esModuleInterop` 的
`__importStar` 會複製 exports 物件，所以沒辦法從測試這端 patch `tradeService`，
只能改共用的 config 物件）。

**驗收結果**：七個 PR 每一個都跑完整的 `npm run build`（含 clean）、`npm run test:dist`
33/33、`node dist/scripts/smoke.js` 5/5、`madge --circular` 維持基準線 2 條。
**export 形狀逐一比對**：70 個模組裡只有兩處差異，都是刻意的（#853 新增的共用 `msOf`、
#850 的 `gameShortLabel`）；#852 的比對當場抓到 `crash/engine` 的 `GROWTH_RATE_PER_SEC`
與 `MAX_DURATION_MS` 在改寫 `module.exports` 時漏了 `export`。
**行為快照**：#851 2,289 行、#852 3,263 行、#853 550 行、#854 332 行、#855 253 行、
#856 88 組，除了上面列的刻意修正之外全部零差異。
**算圖與 worker**：轉換後的 `dist/` 逐支驗過 21 點 / 賭場德州 / 德州撲克 / 射龍門 /
彈珠台（含 GIF）/ 拉霸 GIF / 骰寶 / 幸運轉盤 GIF / 倍率轉盤 GIF / 輪盤 GIF / 魚蝦蟹 /
爬塔 / HI-LO / 刮刮樂 / 火箭 / 賓果大廳 / 賽馬（含 GIF）/ 大樂透共 18 支，全部產出正常。

下一步：Phase 4 第二批（`shop` + `bank` + `profile`）。

---

### Phase 4 第二批：商店、銀行、個人檔案（已完成）

**PR**：#858 → #859 → #860 → #861 → #862，五個 PR 共 29 檔。拆批的軸是「子系統 ×
（service / view）」：service 與它的 view 一定同一個 PR 或相鄰兩個 PR，因為 service 剛宣告好的
回傳聯集，在還是 `.js` 的 view 裡又會退化成 `any`。

| PR | 範圍 | 檔數 |
|---|---|---:|
| #858 | `shop` 核心層：`catalog` / `dailyLimits` / `activeBuff` / `sellableItems` / `roleColor` / `backpackExpansion`(+View) / `stackInfo` / `equipItem` / `buyItem` | 10 |
| #859 | `shop` 畫面層：`backpackView`（1,384 行）/ `shopView` / `buyConfirmView` | 3 |
| #860 | `bank` service：`goldService` / `creditService` / `loanService` / `depositService` / `vaultGraceService` | 5 |
| #861 | `bank` 畫面與互動：`bankView` / `bankModals` / `bankHandlers` | 3 |
| #862 | `profile`：`render` / `tabs` / `viewTypes` ＋ 六個分頁 view | 9 |

**Phase 1 收尾**：新增 `src/types/db/shop.ts`（三個商店 collection）與 `db/bank.ts`
（五個銀行 collection），有 document interface 的 collection 從 63 個變成 71 個。

**這一批學到的**：

- **`as const` 要在 service 那一批就補齊，不能等 view 來發現**。#860 的五個 service
  把 `ok` / `reason` 留成 `boolean` / `string`，service 自己編得過（它不窄化自己的回傳），
  到 #861 的 view 才一次爆出十幾個「`res.vault` 可能是 undefined」。只要聯集裡**有一支**
  的 `reason` 是寬的 `string`，`res.reason === "capacity"` 就完全窄不掉——補一兩處沒用，
  要整個檔案一起補。
- **「config flag 決定兩個值是否為 null」要判物件，不要判 flag**。`buildOverview` 裡
  `goldVault` 與 `goldPrices` 都是 `bank.gold.enabled ? await … : null`，但 TS 連不起
  「同一個 flag」這件事，於是 `if (bank?.gold?.enabled)` 之後它們仍是可能為 null。
  改成 `if (goldVault && goldPrices)`：語意完全相同（兩者非 null 的條件就是那個 flag），
  而且不必用 `!` 把問題蓋掉。
- **Phase 1 的 document interface 又漏了兩個欄位**（第三次中這條）。`UserLevels` 少了
  `streakFreezes`（`/daily` 一直在寫、等級卡一直在讀），而 `gameTitleMeta` 宣告成
  `Record<string, unknown>`、實際上是 `[{ titleId, grantedAt, expiresAt, source, status }]`
  陣列（`gameTitleService` 全程 `$push` / `$pull` / `arrayFilters` 當陣列用）。
  **轉某個模組時，把它讀寫的欄位拿 config 與 `$set` / `$push` 逐一對一次，別信既有型別。**
- **視覺層的回傳聯集要寫在共用檔裡**。`/檔案` 六個分頁各自回傳「只有 `content` 的
  錯誤狀態」或「Components V2 容器」，原本六份各寫各的。抽成 `profile/viewTypes.ts` 的
  `ProfileView` 之後，`render.wrapPayload()` 的兩條分支才對得起實際回傳。
- **假 collection 少一個方法會偽裝成「整個分頁壞掉」**。`gameTitleService` 的
  `cache.count()` 寫成 `client[coll]?.countDocuments(query).catch(…)`——`?.` 只擋
  collection 不存在，不擋「存在但沒有 `countDocuments`」。快照第一版的成就頁兩邊都
  只印「🔧 載入失敗」，看起來一致所以差異為零，其實是**整個分頁根本沒被驗到**。
  比對零差異時要先確認那一組真的有產出內容。
- **覆蓋舊 `.js` 進 `dist/` 做基準線時，相對於 dist 的資產路徑也要一起搭**。產卡的
  字體是用 `<dist>/../fonts` 找的，放在 `.oldcheck/dist/` 底下就變成
  `.oldcheck/fonts/`——舊版整片走文字 fallback、新版正常產圖，看起來像行為變了。
  `ln -s ../fonts .oldcheck/fonts` 就解決。

**附帶修正**：

1. **`backpackExpansionView.shopLine()` 對 `null` 呼叫 `.toLocaleString()`**（#858，
   玩家會遇到的）。`quote()` 在容量剛好頂到上限時 `nextPrice` 是 `null`，而 `shopLine`
   只判斷了 `atCap`。容量 19,995 / 上限 20,000 的玩家一開 `/商店` 的挖礦道具分類
   就整頁發不出去。`tsc` 的 TS18047 抓到，行為快照也實測重現（舊版整支腳本當場死掉）。
2. **`goldService` 三處 `res.value || res` 的並發崩潰**（#860）。`tryDeduct` /
   `claimTerm` / `depositService.claim` 在 mongodb v6 底下，`findOneAndUpdate` 沒命中時
   回的是 `null`，舊寫法會先對 `null` 取 `.value` 而整支拋 TypeError——**那剛好就是這幾行
   想處理的並發情境**（兩筆請求同時領同一張存單、或同時賣光黃金）。
3. **`goldService.getPrices()` 的呼叫端多傳了一個 `client`**（#860），一直被忽略；
   轉型別時順手清掉，`fn.length` 也回到 0（export 形狀比對抓到的）。
4. **`STACKABLE_TYPES` 漏抄一項**（#858）。改寫 `module.exports` 時 `theft_safebox`
   掉了，export 形狀比對當場抓到（`array[16]` vs `array[15]`）——這就是 §11 那條
   「轉換前後逐一比對 `Object.keys()`」的用處。

**驗收結果**：五個 PR 每一個都跑完整的 `npm run build`（含 clean）、`npm run test:dist`
33/33、`npm run smoke:dist` 5/5、`madge --circular` 維持基準線 2 條。
**export 形狀逐一比對**：29 個模組全部一致（除了上面第 3、4 條刻意的改動）。
**行為快照**：#858 151 組（唯一差異是第 1 條的 bug 修正）、#859 232 組零差異、
#860 116 組（3 組是第 2 條的 crash 修正）、#861 183 組（3 組只差 `<t:…>` 的 unix 秒數，
來自真實時鐘）、#862 127 組零差異。

下一步：Phase 4 第三批（`leaderboard` + `quests` + `leveling` + `level`）。

---

### Phase 4 第三批：排行榜、任務、等級（已完成）

**PR**：#864，一個 PR 三個 commit（`leaderboard` 17 檔 → `quests` 14 檔 →
`leveling` + `level` 8 檔），共 39 檔 4,140 行。這一批沒有拆成疊 PR：三個子系統彼此
不互相依賴（只有 `questService` 用到 `grantCoins`、`grantXp` 用到 `badgeChecker`，
都在同一批內），每個 commit 各自跑完整驗證，疊 PR 的 retarget 成本不划算。

| commit | 範圍 | 檔數 |
|---|---|---:|
| 1 | `leaderboard`：`categories` / `render` / `enrich` / `miningLeaderboard` / `titleLeaderboard` / `weeklySummary` ＋ 11 支 fetcher ＋ 新增 `types.ts` / `dateFilter.ts` | 17 |
| 2 | `quests`：`questService`(687 行) / `questBackfill` / `questAssignmentService` / `questView` / `questDefinitions` / `questRewards` / `questNotifyPref` ＋ 兩支通知 ＋ 兩支按鈕 ＋ 三支鉤點清單 ＋ 新增 `types.ts` | 14 |
| 3 | `leveling`：`grantXp` / `grantActivityXp` / `badgeChecker` / `badgeDefinitions` / `levelRoles` / `levelUpAnnouncer` ＋ `level/handlers` 兩支 ＋ 新增 `types.ts` | 8 |

**Phase 1 收尾**：新增 `src/types/db/stats.ts`（MessageStats / VoiceStats /
ChannelActivity）、`db/quest.ts`（QuestProgress / QuestAssignments / QuestSettings），
並在 `db/level.ts` 補上 LevelRole 與 LevelTransaction。有 document interface 的
collection 從 71 個變成 79 個。

**這一批學到的**：

- **`export =` 的模組沒辦法同時 export 型別**（TS2309）。這一批有九個模組是
  `module.exports = <單一函式>`，轉成 `export =` 之後，任何 `export interface` 都會
  讓整支編不過。解法是每個子系統開一個 `types.ts` 放跨模組型別——這反而比各自 export
  好，因為 `QuestHook` 這種形狀本來就該只有一份。**不要為了放型別而把 `export =`
  改成具名 export**：那會改掉 `require()` 回來的形狀，所有呼叫端都要跟著改。
- **`module.exports = fn; module.exports.x = y` 要用 `Object.assign` 保形狀**。
  `grantActivityXp.roll` 與 `levelRoles.getMappingForGuild` 都是這種「函式身上掛屬性」
  的 export，寫成 `export = Object.assign(fn, { roll })` 才能一行不改呼叫端。
  **export 形狀比對腳本要跟著補上「函式自己的 enumerable 屬性」**，不然這兩個屬性
  掉了也看不出來（本來只印 `function:name/arity`）。
- **`interaction.member` 的兩種形狀要一路用 `MemberLike`，不要在葉節點 cast**。
  `twitchSubBonus` / `serverBoostBonus` / `syncLevelRoles` 本來簽在 `GuildMember` 上，
  於是每個呼叫端都得 `as GuildMember`——而那個 cast 正好蓋掉了下面「附帶修正 2」
  那個 bug。改成吃既有的 `MemberLike` + `hasRole()` 之後，型別就會在正確的地方報錯。
- **`$inc` 的動態 key 不能用 `MatchKeysAndValues`**。`grantXp` 的 `counterField` 是
  `xpFrom_<source>` 這種動態欄位，`MatchKeysAndValues<T>`（$set 用的）型別上過不了
  `$inc`；要用 `UpdateFilter<T>["$inc"]`。`$set` 那邊才是 `MatchKeysAndValues<T>`。
- **假 collection 要真的套用 filter 與 update 運算子，領取／重抽的分支才驗得到**。
  任務系統整個建立在原子更新上（`findOneAndUpdate` 帶 `completed: true,
  claimed: { $ne: true }`、`$expr` 檢查次數上限、`quests.$` 位置運算子），用「固定
  回傳值」的假 collection 等於整條路徑都沒跑到。這一批寫了一支 `.checks/fakeMongo.js`
  支援 `$ne` / `$in` / `$gt` / `$exists` / `$or` / `$expr`(`$add`+`$lt`) 與
  `$set`(含點記法與 `arr.$`) / `$inc` / `$setOnInsert` / `$addToSet` / `$pull` /
  `$unset`，以及 `$match` → `$group`，**並把每一步之後的 DB 內容也印進快照**。
  「發幣失敗要回滾 claimed」這類分支就是靠這個才真的被比對到。
- **`Badge.check` / `Badge.progress` 要宣告成吃 `Partial<Doc>`**。`/成就` 圖鑑在玩家
  還沒有 UserLevels 文件時會餵 `{}`（`b.progress(levelDoc || {})`），簽成完整的
  `UserLevelsDoc` 會讓呼叫端編不過。那些 check 本來就只讀 `doc.x || 0`。

**附帶修正**：

1. **賣魚按鈕的任務鉤點從來沒有生效**（commit 2）。`handleFishButton` 寫成
   `applyQuestHooks(client, { userId, guildId, type: "fish_sell_coins", value: total })`
   ——只給了兩個參數，第三個 `hooks` 是 `undefined`，函式開頭
   `if (!Array.isArray(hooks)) return` 直接返回；而且 `fish_sell_coins` 這個 type 在
   `quests.json` 與 `world_events.json` 裡都不存在。整行是死碼，直接移除（沒有「賣魚」
   任務，不是補一個鉤點就能救）。轉成 `.ts` 之後第三個參數是必填的 `QuestHook[]`，
   同樣的漏寫以後會在編譯期擋下來。
2. **升級公告會印成 `<@undefined>`**（commit 3，玩家在公開頻道看得到）。
   `levelUpAnnouncer` 用 `member.id` 組 mention，但 member 一路傳下來是 `MemberLike`
   ——快取沒命中時 `interaction.member` 是 `APIInteractionGuildMember`，它沒有頂層
   `id`（id 在 `user.id`）。釣魚、深層礦坑、地下城都會把這種形狀餵給
   `grantActivityXp` → `grantXp` → `announceLevelUp`，所以升到 5 / 10 / 20 級的
   里程碑公告會印出「🎉 `<@undefined>` 升到 Lv.5 啦！」。改讀 `member.user.id`，
   兩種形狀都對。這就是行為快照裡唯一那一行差異。
3. **三個榜各自複製一份一模一樣的 `getDateFilter()`**（commit 1）。訊息 / 語音 /
   頻道三支 fetcher 收成共用的 `periodDateFilter()`。賭場榜**沒有**併進來：它沒有
   「全部時間」（交易紀錄只留 30 天），而且 period 認不得時預設落在本週而非不過濾，
   語意不同，兩邊都加了註解寫明。
4. **清掉 mongodb v5 的 `findOneAndUpdate(...).value` 殘留 7 處**（commit 2、3）：
   `questService` 5 處、`questAssignmentService`（已在 §8 的 135 處清單內）、`grantXp`。

**驗收結果**：三個 commit 各自跑完整的 `npm run build`（含 clean）、`npm run test:dist`
33/33、`npm run smoke:dist`、`madge --circular` 維持基準線 2 條。
**export 形狀逐一比對**：39 個模組全部一致——唯一的差異是六支
`module.exports = async (…) => {}` 轉成具名函式後 `fn.name` 從 `(anonymous)` 變成函式名
（stack trace 反而好讀）。
**行為快照**：`leaderboard` 1,683 行零差異（13 支 fetcher × 各分支 ＋ `render` 的六種
版型，比對 `ContainerBuilder.toJSON()` 全文）、`quests` 2,566 行 / 93 組零差異、
`leveling` 1,387 行只有上面第 2 條那一行 `<@undefined>` → `<@U9>` 的差異。

### Phase 4 第四批：其餘所有 `features/` 功能（已完成）

`features/` 底下剩下的 97 個 `.js`（19,587 行）一次清完，分四個 PR：

| PR | 範圍 | 檔數 |
| --- | --- | --- |
| #865 | `farm` / `barter` / `market` / `workshop` / `theme` 等 | 20 |
| #866 | `event` / `world_event` / `gameTitles` / `eventBus` / `countdown` / `work` / `quiz` / `voting` / `welfare` / `gameRoom` | 22 |
| #867 | `food` / `reminder` / `reminders` / `settings` / `share` | 19 |
| #868 | `kobo99` / `invite` / `donation` / `twitch` / `freeGames` / `threads` / `recommendation` / `rssWeeklyThreads` / `ticket` | 42 |

**解掉 `barterService` ↔ `barterView` 循環**（#865）：手續費計算抽成
`features/barter/barterFees.ts`，兩邊都只 import 它。全專案循環依賴因此
從基準線的 2 條降到 1 條（只剩 `bossAnnouncer > bossBoard > bossView > bossSummon`）。

**`eventBus` 的 payload 契約從註解變成型別**（#866）：`BusEvents` 介面表 +
泛型 `on<K>` / `emit<K>`，新增事件時少給欄位會直接編不過（對應 §11 的第 7 條）。

**順手修掉的既有 bug**：
1. `/稱號` 的 autocomplete 與 `/成就` 在稱號 id 沒有對應 config 定義時丟 `TypeError`（#866）。
2. `cooldownReminderService` 把 `notifyPrefs` 當成 default import 用，但那個模組沒有
   default export —— 轉檔時才顯形（#867）。
3. `/提醒 調整設定` 的按鈕在查不到參加者時丟 `TypeError`（#867）。
4. `worldEventService` 的函式內 lazy `require` 兩處（§11 第 11 條），改成頂層 import（#866）。
5. mongodb v5 的 `.value` 殘留 12 處（#866）。
6. `kobo99/parser` 的 `cheerio` 在轉檔時被寫成 default import，`cheerio` 沒有 default
   export，會在執行期丟 `Cannot read properties of undefined (reading 'load')`——
   **這個是行為快照抓到的，型別檢查與單元測試都沒擋下來**（#868）。

**新增的 document interface**：`HostedEventDoc`、`CountdownDoc`、`QuizGameDoc`、`FoodDoc`、
`ReminderDoc`、`ReminderJobDoc`、`NotifySettingsDoc`、`CooldownReminderDoc`、
`UserSettingsDoc`、`Kobo99WeekDoc`、`InviteRecordDoc`、`InviteCacheDoc`、
`TwitchLiveStateDoc`、`FreeGamePushedDoc`、`RecommendationDoc` 等。
有型別的 collection 從 79 個增加到 102 個，`Collection<Document>` 只剩 24 個
（都在 Phase 5 才會碰到的 `.js` 模組裡）。

**驗收結果**：四個 PR 各自跑完整的 `npm run build`（含 clean）、`npm run test:dist`
33/33、`npm run smoke:dist` 5/5、`madge --circular`（2 → 1）。
**export 形狀逐一比對**：四批共 103 個模組全部一致。第四批抓到一筆真的漏掉的
export（`grantSkuPerks.SKU_ITEM_FIELD`），其餘差異只有
`module.exports = async (…) => {}` 轉具名函式後 `fn.name` 從空字串變成函式名。
**行為快照**：第二批 5,652 行 / 285 組、第三批 4,346 行、第四批 2,043 行 / 282 組，
正規化掉隨機 id 與真實時鐘後與 master 全量建置零差異。

**Phase 4 到此全部完成**：`src/features/` 底下已經沒有 `.js`（425 個 `.ts`）。
下一步：Phase 5（`commands` 111 檔 28,101 行、`events` 193 檔 33,914 行、
`utils` 75 檔 11,112 行、`httpServer` 17 檔 2,644 行、`config` 3 檔，
加上 `index.js` / `tool` / `services` / `handlers` / `scripts` 共 11 檔，
全專案合計 410 個 `.js`、77,299 行）。

### Phase 5 第一批：`src/utils/` 全部 + `src/config/`（已完成）

`utils` 的 75 個 `.js`（11,112 行）一次清完，分三個 PR：

| PR | 範圍 | 檔數 |
| --- | --- | --- |
| #869 | 基礎工具（logger / loadModule / getLocalCommands / 各 store / autocomplete 資料源 / 農曆與籤詩 / choiceErrorContainer 等）+ `config/survey` | 31 |
| #870 | 卡片渲染鏈（`cardRenderer` / `cardRenderWorker` / `satoriEmoji` / `buildCardData` 等）與 `cardStyles/` 9 種卡面風格 | 24 |
| 本批 | 賭場卡片與 GIF（21 個 `generate*Card` / `generate*Gif`） | 21 |

順手刪掉 3 個零引用的死檔：`buttonPagination.js`、`commandComparing.js`、
`getTwitterPost.js`。

**`src/config/index.js` 刻意留著不轉**：它是 50 幾個 JSON 的 `...spread` 匯總，
`module.exports = {...}` 轉成 `export =` 之後，270 處 `import { shop } from "../config"`
會全部報 TS2497（`export =` 只能用 `import x = require()` 取用）；改成具名 export 則要
手抄 70 個 key、每加一個設定檔就要同步一次，違反 CLAUDE.md 的 config 驅動原則。
`config/server.js` 同理留著，只補 JSDoc 讓 `noImplicitAny` 乾淨。這兩檔留到
Phase 6 連同 `module` 設定一起處理。

**`gif-encoder-2` 補了一份型別宣告**（`src/types/gif-encoder-2.d.ts`）：套件本身沒附型別，
只宣告實際用到的建構子與 `setDelay` / `setRepeat` / `setQuality` / `addFrame` / `out.getData`。

**順手修掉的既有 bug**：
1. `logger.child()` 一呼叫就 `RangeError: Maximum call stack size exceeded`——
   舊檔 `module.exports = logger;` 之後又寫 `module.exports.child = (b) => logger.child(b);`，
   兩者是同一個物件，等於把 `child` 指向自己。目前沒有呼叫端，已改成直接用 pino 自己的 `child`（#869）。
2. `getStraw()` 在權重迴圈走完時會回 `undefined`，`/求籤` 緊接著 `.replace()`（#869）。
3. `generateLevelUpCard` 的快取鍵只有 `username` 有效（`fromLevel` / `toLevel` / `userId` /
   `cardAccent` 這四個欄位根本沒有呼叫端傳），同一個人第二次升級會拿到上一張卡。
   改成用畫面上看得到的欄位組鍵（#870）。
4. `registerCommands` 裡 `typeof data?.toJSON === "function" ? data.toJSON() : { ...data }`
   的後半是死碼，而且會讓型別變成 Discord 的 `set()` 吃不下的聯集（#869）。

**轉檔時踩到的型別坑**（補進 §11 的實務清單）：
- `LruCache` 不帶泛型預設是 `unknown`，產卡函式的回傳會變成 `{}`，Discord 的
  `AttachmentBuilder` 當場報錯。所有 `new LruCache(...)` 都要寫 `<string, Buffer>`。
- satori 是「有時有 default、有時沒有」的雙形狀 CJS 套件，worker 裡原本的
  `mod.default ?? mod` 寫法要保留，不能簡化成 default import。
- `data.tier` 在錢包卡是贊助等級字串、在升級卡是 `LevelTier` 物件，共用一個
  `CardData` 會互相污染。拆成 `CardDataBase` + 兩支子介面（`cardStyles/types.ts`）。
- 盤面類的查表（花色路徑、點數標籤、骰面點點、馬匹配色）一律標 `Record<string, ...>` /
  `Record<number, ...>`，否則 config 來的字串 key 會報 TS7053。
- `const showJackpotBanner = data.jackpotPool != null` 這種 flag 不會讓讀取端窄化，
  照 §11 的規則改成直接判物件本身（`jackpotPool !== null`）。

**驗收結果**：三個 PR 各自跑完整的 `npm run build`（含 clean）、`npm run test:dist` 33/33、
`npm run smoke:dist` 5/5、`madge --circular` 0 條。
**export 形狀逐一比對**：三批共 99 個模組，唯一的差異是上面第 1 點的 `logger.child`。
**行為快照**：第一批 160 行、第二批 2,778 行（含 7 張真的算出來的 PNG）、
第三批 22 組賭場卡片與 GIF（PNG / GIF 的 buffer 長度與前 16 bytes），
與 master 全量建置零差異。`cdn.jsdelivr.net`（twemoji）在容器裡被網路政策擋著，
兩邊都一樣走 emoji fallback，不影響比對。

**進度**：`src/utils/` 與 `src/features/` 底下都已經沒有 `.js`。全專案剩 334 個 `.js`、
66,153 行 —— `events` 193、`commands` 111、`httpServer` 17、`scripts` 4、`tool` 3、
`services` 2、`config` 2、`handlers` 1、`index.js` 1。
下一步：Phase 5 第二批（`commands`）。

---

### Phase 5 第二批：`src/commands/` 全部 111 檔（已完成）

28,101 行、27 個分類一次清完，依分類拆成四個 PR：

| PR | 範圍 | 檔數 |
| --- | --- | --- |
| #872 | `casino`（含 `/賭場` 母指令）＋ 修好指令註冊整個中斷的線上回歸 | 23 |
| #873 | `mining` + `fishing` + `farm` | 20 |
| #874 | `economy` + `stock` + `guild_club` + `boss` | 26 |
| 本批 | 其餘 19 個分類（general / event / dev / profile / level / quiz / title / world_event / food / draw / weather / shop / roles / leaderboard / ask / post / stats / ticket / recommendation） | 42 |

**`src/utils/commandData.ts`（#872 新增）**：這個 repo 的 `data` 有兩種形狀——
`SlashCommandBuilder` 與**已經序列化好的 JSON body**（`/賭場` 的 options 要從 20 支遊戲
動態組出來，所以直接寫成 JSON）。`registerCommands` 裡那段「`toJSON` 不是函式就 `{ ...data }`」
在 #869 被當成死碼刪掉，於是每次啟動都丟 `data.toJSON is not a function`、被外層
try/catch 吃掉 → `applicationCommands.set()` 從來沒被呼叫，**一支指令都沒送到 Discord**
（Discord 留著舊版定義，所以表面上看不出來）。取 JSON 的邏輯抽成共用模組，
`registerCommands` / `/賭場` / `smoke.js` 三處共用。

**順手修掉的既有 bug**：
1. `oreLabel` 的中文名稱表複製了 4 份，其中 `encounterService` 與 `handleStoneAppraisal`
   只查 `mining.ores`，特殊礦 / 活動礦會把 snake_case key 印給玩家。
   抽成 `src/features/mining/oreLabel.ts`（#873）。
2. `/挖礦` 的背包空位行與 `/釣魚` 的耐久警告行可能把空字串 / null 餵給 `setContent`，
   Discord 會整則訊息拒收（#873）。
3. `/收成` 在 `ready_at` 缺漏時顯示 1970 年、`/贈送` 把 `interaction.member` 當
   `GuildMember` 用（#873）。
4. `/轉帳` 對已退出伺服器的收款人丟 TypeError、`/公會 寄售` 對沒有定義的 item id 丟
   TypeError、`/通緝榜` 印 `<t:NaN:R>`、`BossStatus` 漏了 `/clearboss` 實際會寫的
   `"aborted"`、`/稅務紀錄` 拿 `Number.isFinite` 當型別守衛（#874）。
5. **`/檔案` 六個分頁的名字在快取沒命中時會變成玩家的 Discord 帳號名**：
   `member?.displayName || target.username`，但 `interaction.member` 在快取未命中時是
   `APIInteractionGuildMember`（只有 `nick`，沒有 `displayName`）。
   `ProfileViewArgs.member` 放寬成 `MemberLike`，六支 view 一律改走
   `displayNameOf()`（本批）。
6. 三支指令在 `editReply` 上帶 `MessageFlags.Ephemeral`（editReply 吃不到，
   ephemeral 在 `deferReply` 當下就定了）——死碼，已移除（本批）。

**轉檔時踩到的型別坑**（補進 §11）：
- **`.checks/shape.js` 要給絕對路徑**：相對的 `dist` 會 MODULE_NOT_FOUND，而腳本把
  錯誤寫進輸出檔 → 兩邊都是空檔、diff 零差異，看起來像「完全沒變」。
  **比對零差異時一定要先確認兩邊檔案真的有內容**（112 行 / 8,594 行）。
- **成功分支沒有共同判別子的聯集要自己加一個 `kind`**：`theftService.report` 原本靠
  「有沒有某個欄位」分流，TS 完全窄化不了；補上
  `kind: "no_case" | "bad_event" | "good_event" | "investigated"` 之後指令層的分支才對得起來。
- **`satisfies` 不能帶額外欄位**，所以 command 模組要外掛具名 API 時一律
  `export = Object.assign(command, { ... })`。
- **固定 choices 的欄位可以 cast 成 document 的聯集**（`/紅包 類型`、`/吃什麼 類別`），
  但要在註解寫明「這個欄位是固定 choices」，不要放寬 document 型別。
- **`interaction.options.getString("x")` 在必填欄位要寫 `getString("x", true)`**，
  不要在下游補 `|| ""`——補了之後「Discord 沒送這個必填欄位」這種真的壞掉的情況會被吃掉。

**驗收結果**：四個 PR 各自跑完整的 `npm run build`（含 clean）、`npm run test:dist` 33/33、
`npm run smoke:dist` 5/5、`madge --circular src` 0 條。
**export 形狀逐一比對**：112 個指令模組（含掛在函式上的 `autocomplete` 等 API），
與 master 全量建置零差異。
**指令 JSON 逐一比對**：111 支指令序列化後 8,594 行，零差異——
這一關是這批最重要的驗收，因為指令定義只要有一個欄位跑掉，Discord 那邊就是
「玩家看到的選單變了」。
**非指令檔的產出比對**：本批改到的 18 個 feature 檔，逐一 diff 編出來的 `dist/*.js`，
只有 `profile/views/*`（第 5 點的 bug 修正）、`reminderService`（`Object.assign` 取代
`doc._id = id`）、`threadsLinkResolver`（`as const`）有差，全部如預期。

**進度**：`src/commands/` 底下已經沒有 `.js`。全專案剩 223 個 `.js`、38,061 行 ——
`events` 193、`httpServer` 17、`scripts` 4、`tool` 3、`services` 2、`config` 2、
`handlers` 1、`index.js` 1。
下一步：Phase 5 第三批（`events` 193 檔 33,914 行）。

### Phase 5 第三批：`src/events/` 全部 193 檔（已完成）

紀錄見本節開頭（#876–#879）。

### Phase 5 第四批：`httpServer` / 進入點 / 腳本與工具（已完成，Phase 5 收尾）

剩下的 28 個 `.js`（4,014 行）一次轉完，單一 PR 單次部署：`httpServer` 17 檔、
`scripts` 4（smoke / resetEquipWear / updateCalendar / verifyCalendar）、
`tool` 3（deploy / get / delete-commands）、`services` 2
（mapMetaFetcher / recommendationClassifier）、`handlers/eventHandler` 1、
`src/index.ts` 1。拆兩個 PR 的價值不如「一次部署、一次確認機器人真的起得來」，
而且這批彼此相依（`index` → `eventHandler` → `httpServer`，smoke 同時吃三者）。

**部署相關的路徑一併收齊**（這批最容易出事的地方，不是型別）：

- `Dockerfile` 走的是 `npm run build` + `node dist/index.js`，不需要改。
- `package.json` 的 `main` 從 `src/index.js` 改成 `dist/index.js`。
- `update-calendar` / `verify-calendar` 兩個 npm script 原本直接
  `node ./src/scripts/*.js`，轉成 `.ts` 之後只能跑 `dist/`。
- **兩支行事曆腳本的資料路徑要跟著改**：它們寫 / 讀的是「原始碼裡那一份」
  `src/data/calender.json`（之後會被 commit，建置時由 `copyAssets` 複製進
  `dist/data/`）。原本寫 `path.join(__dirname, "../data/calender.json")`，
  從 `dist/scripts/` 跑會變成寫進 `dist/data/`，而 `npm run build` 的 `clean`
  會把整個 `dist/` 砍掉 → 更新完的資料下一次建置就不見了。改成
  `path.join(__dirname, "..", "..", "src", "data", "calender.json")`，
  從 `src/scripts/` 或 `dist/scripts/` 往上兩層都是 repo 根目錄。
- README 裡 `node src/tool/*.js` 與進入點的說明一併改成 `dist/`。

**新增的型別基礎建設**：

- `src/types/express.d.ts`：`Express.Request.admin` 的模組擴充
  （`{ userId, guildId, isOwner, member }`）。宣告為必填，理由與 `client.d.ts`
  同一套——所有讀 `req.admin` 的 handler 都掛在 `requireAdmin` 之後。
- 六個 collection 補上 document interface，`Collection<Document>` 19 → 14 個：
  `WorkProfileDoc`（新檔 `types/db/work.ts`）、`DonationSessionDoc` /
  `DonationRecordDoc` / `UnmatchedDonationDoc`（新檔 `types/db/donation.ts`）、
  `TwitchScoreFlushDoc`（加在 `types/db/twitch.ts`）。
- `RecommendationMapMeta` 原本是佔位用的 `{ url?, title?, address?, [k]: unknown }`，
  跟實際存進去的東西（`mapMetaFetcher` 回傳的 `sourceUrl` / `placeName` / `lat`…）
  完全對不上。改成真實形狀，`mapMetaFetcher` 的 `MapMeta` 直接 alias 過去，
  形狀只留一份。

**順手修掉的既有 bug**（全部是轉檔時 tsc 直接指出來的）：

1. **`/api/v1/u/:userId`（公開玩家卡片）的「打工次數」永遠是 0**：
   `work_count_total` 存在 `WorkProfiles`，不在 `MiningProfiles`，而這支一直從
   mining profile 讀。改成另外查 `workProfilesCollection`。
2. **同一支 API 的「已裝備稱號」永遠是 null**：讀的是 `UserLevels.equippedTitle`，
   但全專案沒有任何地方寫這個欄位——實際欄位是 `UserLevels.title`
   （`gameTitleService` / `equipItem` / `shopExpiryScheduler` 都寫它）。
   順便把那個多餘的第二次 `userLevelsCollection.findOne` 拿掉（同一份文件查兩次）。
3. **後台調整金幣的回應 `newBalance` 永遠是 null**：`grantCoins` 回的是整份
   `UserCoins` 文件（`doc.totalCoins`），沒有 `newBalance` 這個欄位。改成
   `result?.doc?.totalCoins`，與 `welfareService` / `theftService` 的取法一致。

**型別上的小改動（行為不變，寫在這裡免得之後被當成多餘）**：

- `maintenanceMode.isBlockedInteraction()` 宣告成型別守衛
  （`interaction is RepliableInteraction`）。它對 autocomplete 一律回 false，
  所以回 true 的必定可回覆；這樣 `eventHandler` 接著餵給 `sendNotice()`
  不用 cast。
- `src/index.ts` 的 `makeRequest` monkeypatch：`client.rest.options.makeRequest`
  在型別上是 `readonly`，寫入時要繞過唯讀宣告，但簽章仍綁 discord.js 自己的。
  另外 **multipart helper 的 `init` 不能標 undici 的 `RequestInit`**：repo 根目錄與
  `@discordjs/rest` 各帶一份 undici 型別，兩邊的 `FormData` 互不相容（這正是這個
  patch 要繞過的版本落差）。改用檔內的結構型別 `RequestInitLike`。
- `express` 的 query 參數（`req.query.period` 等）在餵進 service 前一律 `String()`：
  陣列型 query（`?period=a&period=b`）兩種寫法都會落到同一個預設值，行為不變。

**驗收結果**（這批的重點是「部署後真的起得來」，所以比對做得比前幾批密）：

- `tsc --noEmit` 0 錯、完整 `npm run build`（含 clean）、`npm run test:dist` 33/33、
  `npm run smoke:dist` 5/5、`madge --circular` src 與 dist 皆 0 條。
- **export 形狀逐一比對**：20 個「require 沒有副作用」的模組（`tool/` 與 `scripts/`
  require 當下就執行，不能進比對腳本），與 master 全量建置零差異。
- **express 路由表逐一比對**：掛好的 40 條 route（method + path，含巢狀 router）
  零差異。這一關是這批最重要的驗收——路由掛錯位置 tsc 完全看不到。
- **行為快照**：`mapMetaFetcher.parseUrlPlace` / `formatMapContextForPrompt` 與
  `recommendationClassifier` 的啟發式退路（不設 API key）共 21 行輸出，零差異。
- **編譯產物正規化 diff**：28 檔逐一比對，剩下的差異只有上面列的三個 bug 修正、
  行事曆路徑、以及 `catch (err)` → `catch (error)` 這類改名與排版。

**進度**：`src/` 底下只剩 `config/index.js` 與 `config/server.js` 兩個刻意保留的
`.js`。下一步是 Phase 6（strict），盤點見 §10.1。

### 10.1 Phase 6（strict）錯誤數盤點（2026-12-22 實測）

在目前的 tsconfig（`strictNullChecks` 已開）之上逐一加開選項，`tsc --noEmit
--incremental false`（不吃 `.tsbuildinfo` 快取）實測：

| 選項 | 錯誤數 | 備註 |
|---|---:|---|
| `noImplicitAny` | 3,241 | 大宗，幾乎都是「參數沒寫型別」 |
| `useUnknownInCatchVariables` | 472 | `catch (err)` 之後讀 `err.message` |
| `strictFunctionTypes` | 1 | |
| `strictBindCallApply` | 0 | |
| `strictPropertyInitialization` | 0 | |
| `noImplicitThis` | 0 | |
| `alwaysStrict` | 0 | |
| **`strict: true`（全開）** | **3,714** | |

`strict: true` 的錯誤碼分布：TS7006（參數隱含 any）2,381、TS7031（解構的 binding
element 隱含 any）442、TS18046（`unknown` 型別的存取，就是 catch 變數）397、
TS7053（用字串 index 存取沒有 index signature 的物件）394、TS2339（屬性不存在）83，
其餘 TS2345 / TS2322 / TS18048 共 17 個。**真正需要動腦的只有最後那 100 個**，
前 3,600 個是機械式補標註（前幾批的經驗是批次標註 + 跑一次 tsc 把標錯的揪回來）。

依目錄分布（`strict: true`）：`events/interactionCreate` 1,231、`events/ready` 438、
`commands/mining` 267、`features/guild_club` 185（含 `warehouse` 77）、
`commands/stock` 102、`commands/casino` 100、`features/farm` 88、
`commands/general` 85、`commands/fishing` 82、`commands/economy` 76、
`features/boss` 61。

不在 `strict` 裡、之後可以考慮的：`noUncheckedIndexedAccess` 910、
`exactOptionalPropertyTypes` 289、`noImplicitReturns` 83、`noUnusedLocals` 59、
`noFallthroughCasesInSwitch` 0。

**Phase 6 另外一定要處理的**：`src/config/index.js` 與 `src/config/server.js`
（Phase 5 第一批刻意沒轉）。它們是 50 幾個 JSON 的 `...spread` 匯總，轉 `export =`
會讓 270 處 `import { shop } from "../config"` 全部報 TS2497，所以要連 `module` /
`esModuleInterop` 的設定一起重新決定，不能單獨轉。

### 10.2 Phase 6（strict）完成紀錄（2026-12-23）

`tsconfig.json` 的 `"strict": true` 已正式打開，子選項那串列舉同時刪掉
（全開之後是多餘的）。`tsc --noEmit --incremental false` 0 錯。

分七個 PR 推進，每一批都獨立驗證＋合併部署：

| PR | 範圍 | 規模 |
|---|---|---|
| #881 | `config/index.ts` + `config/server.ts` | 2 檔（§10.1 最後一段的待辦） |
| #882 | `useUnknownInCatchVariables`（catch 變數改 `unknown`） | 210 檔，新增 `src/utils/errorInfo.ts` |
| #883 | `src/features` 的 `noImplicitAny` | 109 檔 |
| #884 | `src/commands` 的 `noImplicitAny` | 19 個分類 72 檔，約 800 處 |
| #885 | `src/events/interactionCreate` | 89 檔，約 1,000 處 |
| #886 | 其餘事件目錄 + `src/httpServer` | 110 檔，466 處 |
| #887 | 打開 `"strict": true` + 本節 | tsconfig 與本文件 |

實際做法與 §10.1 的預估一致：96% 是機械式補參數標註（腳本依 TS7006 的
行列位置就地插入，再跑一次 `tsc` 把標錯的揪回來），真正要動腦的是剩下那些
判別聯集、`$set` 相關性、以及「config 根本沒有這個 key」的讀取。

**這一輪額外抽出來的共用型別**：`src/types/serviceResult.ts` 的 `LooseResult`
（把失敗分支獨有的欄位轉成選填，讓「一次組好所有 reason 訊息」的寫法吃得下
聯集）、`src/types/command.ts` 的 `CommandEntryInteraction`、
`src/types/handler.ts` 的 `MessageComponentNode`、`src/utils/memberRoles.ts`
的 `fetchGuildMember`。

**順手修掉的既有 bug** 共 20 幾個，集中在三類：

1. **成員快取沒命中時 `interaction.member` 是 `APIInteractionGuildMember`**
   （沒有頂層 `id` / `displayName`、`permissions` 是字串沒有 `has()`、
   `roles` 只是 `string[]`）。入伺年資檢查、`/setup-roles` 的管理員判定、
   身分組增刪、`/指令` 驗證層的開發者與權限檢查都踩過。
2. **`findOneAndUpdate` 的 `.value` 包裝殘留**（driver v6 直接回文件）共 20 幾處。
3. **名稱表複製多份而其中一份漏更新**，把 snake_case key 印給玩家。

**接下來可以考慮的**（都不在 `strict` 裡，§10.1 已盤點）：
`noUncheckedIndexedAccess` 910、`exactOptionalPropertyTypes` 289、
`noImplicitReturns` 83、`noUnusedLocals` 59。

---

## 10.3 Phase 7（結構重構）進度

| 項目 | 狀態 | PR |
|---|---|---|
| interactionCreate 的 handler 註冊表 | ✅ 2026-12-23 完成並部署 | #888（派發機制）、#889（89 支 handler 標 `customIdPrefixes`） |
| 拆 `connectDb.ts` | ✅ 2026-12-23 完成並部署 | #890 |
| 統一目錄命名（`level`/`leveling` 等） | ✅ 2026-12-23 完成並部署 | #891 |
| `console.log` → 統一 logger | ✅ 2026-12-23 完成並部署 | #892（logger 本體）、#893（events / db / handlers 509 處）、#894（features 319 處）、#895（commands / utils / services 244 處） |
| `client` 服務定位器 → `db` 物件注入 | 未開始（風險最高，約 2,200 處 / 341 檔） | |

### 拆 `connectDb.ts`（#890）

2,091 行拆成三塊，**行為零變化**：

| 檔案 | 行數 | 職責 |
|---|---:|---|
| `src/events/ready/connectDb.ts` | 45 | 重入防護、`MONGO_URI` fail fast、建連線、外層 try/catch |
| `src/db/collections.ts` | 458 | 宣告 126 個 collection（含文件型別）＋掛上 `client` 的 135 個屬性 |
| `src/db/indexes.ts` | 1,700 | 建索引、移除孤兒 collection 與冗餘索引、幾段 idempotent 的一次性資料修補 |

`declareCollections()` 回傳所有 collection，型別 `DbCollections = ReturnType<typeof declareCollections>`
再餵給 `ensureIndexes(database, collections)`，所以新增 collection 只要改一個檔，型別自動流到索引那邊。

**不要重排 `indexes.ts` 的內容**：索引之間夾著一次性資料修補，有幾段必須先於它依賴的唯一索引執行
（例：FoodList 補 `category` 要在 `uniq_food_identity` 之前，否則重複資料會讓建索引失敗）。
照職責再拆成 indexes / migrations 兩檔就會打亂這個順序。

**驗證方式（這種「搬家型」重構沒辦法逐檔 diff dist）**：用假的 mongodb driver 攔 `MongoClient`，
把 `collection()` / `createIndex()` / `dropIndex()` / `dropCollection()` / `updateMany()` …
依序記下來，對 master 與本分支各跑一次 `connectDb`，逐行 diff。實測兩邊都是
**437 個操作、順序與參數完全相同**，掛到 `client` 的也都是同樣 135 個屬性。

---

## 11. 建議加進 CLAUDE.md 的規則（遷移期間）

遷移開始後，以下規則要寫進 CLAUDE.md，否則新寫的程式碼會持續產生要回頭清的債：

1. **新檔案一律用 `.ts` 寫**，不要再新增 `.js`。
2. **`module.exports = fn` 形狀的檔案（event / command / handler）轉 TS 一律用 `export =`**，禁止 `export default`。
3. **禁止 `as any` 與 `@ts-ignore`**；真的需要跳過檢查用 `// @ts-expect-error <原因>`。
4. **禁止新增 `|| {}` / `?? {}` 防禦寫法**（既有規則「不做防禦性空轉」的具體化）。
5. **service 的回傳值一律用 `@returns` / 型別標註把 discriminated union 寫出來**（`{ ok: false; reason: "a" \| "b" } | { ok: true; ... }`），不要只靠一堆 `return { ok: false, ... }` 讓 TS 自己推 —— 物件字面值在 return 位置會把 `ok` widen 成 `boolean`，union 就沒有 discriminant，呼叫端讀 `result.xxx` 全部變 possibly undefined（Phase 2.5 的最大宗錯誤，實例見該節）。`reason` 寫成字面值聯集而不是 `string`，呼叫端才能按 `reason` 分支。
6. **新增 collection 時，同步在 `src/types/client.d.ts` 宣告並寫 document interface**（和既有「新增 collection 要建索引」規則並列）。
7. **新增 eventBus 事件時，同步更新 `BusEvents` 型別表**（取代目前寫在註解裡的 payload 契約）。
8. **改 DB 欄位時，`defaultProfile()`（或等價的 schema 來源）與 `src/types/db/` 的 interface 要一起改**；tsc 會雙向擋，但別為了讓它過就把欄位改成 optional。
9. **寫入用 `fields<T>()` 包起來**（`$set` / `$setOnInsert` / `$inc` 的欄位名才會被檢查）；`Collection<T>` 本身抓不到欄位名打錯。
10. **`findOneAndUpdate` 不要再寫 `res.value || res`**：mongodb v6 直接回傳文件，`.value` 是 v5 殘留的死碼。沒有 `upsert` 時它會回 `null`，`res.value` 是會真的丟 TypeError 的（§2.8）。
11. **不要用「函式內 lazy require」繞過循環依賴**。那個寫法通常還會配一個吞掉載入錯誤的 `try/catch`，把「模組還沒載好」偽裝成業務錯誤。正解是把被繞的那一側改成既有事件的訂閱者（`events/ready/*Listener.js` + eventBus），模式見 §10 的 #827。
12. **原始碼裡不要寫原始控制位元組**，要用跳脫字元（`\0`、`\x1b`）。寫成原始位元組會讓 `grep` 與 `git diff` 把整個檔案當 binary 而預設不顯示內容，之後在那個檔裡搜任何東西都會落空（§2.8）。

### 統一目錄命名（#891）

純搬移，**行為零變化**：沒有任何載入器依賴這些目錄名（`eventHandler` 只掃 `src/events/`，
指令載入器只掃 `src/commands/`，兩者都是逐檔 require，不看分類資料夾叫什麼），
所以改名只牽涉 import 路徑與文件。

| 舊 | 新 | 理由 |
|---|---|---|
| `features/level/handlers/{giveRoleXp,levelRoles}.ts` | `features/leveling/handlers/` | `level` 整個目錄只有這兩支指令 handler，核心邏輯一直都在 `leveling`。併過去之後 `features/level` 消失，不再有「兩個等級目錄」。 |
| `features/reminders/` | `features/notify/` | 裡面是冷卻到點 DM（`cooldownReminderService`）＋通知總開關（`notifyPrefs` / `notifySettingsView`），本質是「通知」而不是 `/提醒`。改名之後跟 `features/reminder`（`/提醒` 指令的服務）不會再混。 |
| `features/market/` | `features/oreMarket/` | 只有 `orePriceEngine`（每日礦石市價），呼叫端早就叫 `oreMarketScheduler` / `commands/mining/oreMarket`。 |
| `features/guild_club/`、`commands/guild_club/` | `features/guildClub/`、`commands/guildClub/` | 全專案唯二的 snake_case 目錄之一；其餘 48 個 feature 目錄都是 camelCase。 |
| `features/world_event/`、`commands/world_event/` | `features/worldEvent/`、`commands/worldEvent/` | 同上。 |

保持不變（**不是**資料夾名稱，改了會壞）：DB 欄位 `guild_club_id` / `guild_club_name`、
config 檔 `src/config/guild_club.json`、HTTP 路由 `/api/v1/guild_clubs`、
collection 名稱、customId 前綴、`source: "world_event"` 這類寫進 DB 的標記。
`features/reminder`（`/提醒`）與 `features/marketplace`（拍賣行）名稱沿用，沒有動。

驗收：`tsc --noEmit` 0 錯、`npm run build`（含 clean）、`test:dist`、`smoke:dist`、
`madge --circular src` 0 條、111 支指令的 `data` JSON 與 master 逐字相同、
`dist/` 對 master 逐檔 diff 只有檔案路徑搬家（內容差異僅限 import 路徑字串）。

### 統一日誌格式（Phase 7 第四項）

`src/utils/logger.ts` 原本有兩個問題，讓它沒辦法當全專案的唯一出口：

1. **正式環境是 JSON、等級是數字**（`"level":50`）。線上查問題的方式是
   `docker logs bbbot | grep ...`，數字等級讓「grep error」完全抓不到；
   開發環境走 `pino-pretty`、正式環境走 JSON，兩邊格式還不一樣。
2. **`pino-pretty` 掛成 `transport`**（worker thread），`process.exit()` 時
   尾端的日誌會掉。

改法：

- `pino-pretty` 改成**同步 stream**（`pino(opts, pretty({ sync: true }))`），
  dev 與 production 共用同一套格式，只差 `colorize`。
- 加 `formatters.level`，等級輸出成 `ERROR` / `WARN` / `INFO` / `DEBUG` 字串。
- `messageFormat: "{if source}[{source}] {end}{msg}"`，`source` 變成訊息前綴而不是
  另外一行欄位。
- 預設等級改成 `debug`（原本 production 預設 `info`）。專案原本的 `console.log`
  不分等級一律印出，預設 `info` 會讓既有的診斷訊息在正式環境直接消失。
  要安靜就設 `LOG_LEVEL=info`。

輸出長這樣：

```
2026-12-23 05:40:12 ERROR: [STOCK] /股市 紀錄 失敗：...
2026-12-23 05:40:12 WARN: [scratch-button] 互動已逾期,無法 defer
    gameId: "g1"
```

等級對照（`console.log` 搬過來時照 `colors` 的顏色判斷，那是既有的約定）：

| 原本 | 新的 | 量 |
|---|---|---:|
| `.red` | `logger.error` | 515 |
| `.yellow` | `logger.warn` | 358 |
| `.cyan` / `.green` / `.white` / `.blue` / `.magenta` | `logger.info` | 121 |
| `.gray` / `.grey` | `logger.debug` | 63 |

純命令列腳本（`src/scripts/`、`src/tool/`）的輸出**保留 `console.log`**：
那是給操作者看的終端輸出，不是伺服器日誌，加上時間戳與等級前綴只會變難讀。
`src/utils/logger.ts` 自己的 fallback wrapper 當然也是 `console`。

#### 搬運的做法與抓到的坑

1,072 處是機械式替換（codemod：拔掉尾端的 `.顏色`、拔掉開頭的 `[ERROR]` / `[WARN]` 標籤、
依顏色決定等級、補 `import logger = require(...)`、整檔不再用顏色就拔掉 `import "colors";`），
剩下 15 處人工判斷。

- **`console.log(msg, err)` 照抄成 `logger.error(msg, err)` 會把 Error 整個弄不見**。
  pino 的第二個以後的參數是 printf 格式參數，訊息裡沒有 `%s` 就直接被丟掉。
  一律改寫成 `logger.error({ err }, msg)`，stack 才會印出來。
  受影響的是 `index.ts` 的三個 process 層級 handler（`error` / `unhandledRejection` /
  `uncaughtException`）與 `handlers/eventHandler.ts`——**全專案最不能掉訊息的四處**。
  驗收腳本：掃所有 `logger.*` 呼叫，只要頂層有兩個以上參數而第一個不是 `{` 開頭就報警。
- **同一個 `console.log` 帶兩種顏色的要拆開**：`marketScheduler` 的 tick 心跳寫成
  `failed > 0 ? line.red : line`，拆成 `failed > 0 → error`、否則 `debug`。
- **標籤與顏色打架時以顏色為準**（全樹只有 10 處）：`[INFO] ...功能未啟用`.gray 這種，
  實際語意是 debug，標籤是舊習慣留下的。
- **最強的驗收是「訊息內容逐筆比對」**：寫一支抽取器列出全樹每一處
  `console.*` / `logger.*` 的參數（拔掉顏色與等級標籤、空白正規化），對 master 比對
  1,296 筆。零差異就證明沒有任何一條訊息被改字、漏掉或多出來——這是 tsc、單元測試、
  煙霧測試全都不會抓的東西。差異只該剩下上面那幾處刻意的改寫。

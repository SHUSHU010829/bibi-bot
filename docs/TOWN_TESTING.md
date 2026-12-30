# 逼逼鎮：試玩與開鎮步驟

## 用測試機器人跑 develop

請在**自己的電腦**上做，不要在正式主機（VPS）上做。

> ⚠️ 不要用 `docker compose up` 測試。`docker-compose.yml` 的容器名稱是固定的，在正式主機上執行可能把正式的容器換掉。

### 準備一次就好

1. 安裝 Node 24 與 Docker。
2. 到 [Discord Developer Portal](https://discord.com/developers/applications) **新開一個應用程式**當測試機器人，開啟 Server Members Intent 和 Message Content Intent。
3. 新開一個測試伺服器，只邀請測試機器人進去（邀請時勾 `bot` 和 `applications.commands`）。**不要把它邀進正式伺服器**：設定檔裡的頻道 ID 是正式伺服器的，排程訊息會發過去。
4. 另外 clone 一份乾淨的程式碼：
   ```bash
   git clone -b develop https://github.com/SHUSHU010829/bibi-bot.git bibi-bot-test
   cd bibi-bot-test
   npm install
   ```
5. 開一個只綁本機的測試資料庫（用 27018，避開你可能開著的其他 MongoDB 或 SSH tunnel）：
   ```bash
   docker run -d --name bibi-test-mongo -p 127.0.0.1:27018:27017 mongo:7
   ```
6. 在 `bibi-bot-test` 建立 `.env.test`（不要建 `.env`，也不要複製正式的 `.env`）：
   ```bash
   BOT_TOKEN=測試機器人的 token
   GUILD_ID=測試伺服器 ID
   DEVELOPER_IDS=你的 Discord 使用者 ID
   MONGO_URI=mongodb://127.0.0.1:27018/
   ```

### 每次啟動

```bash
git pull
npm run town:test
```

### 為什麼不會碰到正式資料庫

`npm run town:test` 啟動前會檢查，任何一項不符就停下來：

- 資料夾裡不能有 `.env`。
- `MONGO_URI` 只能指向本機。
- 資料庫必須是空的，或是這個啟動器之前建立的（第一次啟動會寫入一個記號）。就算本機連接埠其實是通到正式機的 tunnel，裡面已經有資料、沒有記號，也會被擋下。

啟動時還會關掉所有對外推播（書單、限時免費、Twitch、心跳監控）並清空抖內與網站 API 的密鑰。正式資料庫本身沒有對外開放連接埠。

### 試玩要點

- `/鎮` 開面板。測試啟動器預設等同「全體開放」且新手限制全開。
- 要測開放前只有測試人員看得到的狀態：`.env.test` 加 `TOWN_OPEN_TO_ALL=false`，`TOWN_TESTER_IDS=` 填測試者 ID。
- 要測新手分天開放：加 `TOWN_SKIP_UNLOCK=false`。
- 商隊需要逼幣：用 `/管理 給金幣`（伺服器管理員）發給自己。
- 委託、商隊、劫商需要第二個帳號。
- 週排行週一 00:10 結算；要看公告就在 `config/town.json` 的 `announceChannelId` 填測試頻道 ID（不要 commit）。

### 第二階段：職業與接力遠征

- `/鎮` 面板多了「職業」和「遠征」兩顆按鈕。兩個功能各有開關：`config/town.json` 的 `town.jobs.enabled`、`town.expedition.enabled`，建議一起開。
- 職業第一次選免費；週中換要 20,000，週一免費。起始等級看舊紀錄，新帳號是 Lv.1。
- 要試天賦和製作，先在測試資料庫調等級：`TownProfiles` 的 `jobs.<職業>.xp`（Lv.5 是 580，Lv.10 是 1980）。
- 遠征新帳號只能開 1F。要試 3F、5F 得有地城通關紀錄。
- 接力需要兩個帳號。自己接自己的下一棒要等 2 小時；想快點走完可以暫時調小 `town.expedition.soloDelayMs`（不要 commit）。
- 遠征 48 小時到期，每 10 分鐘收尾一次，照已完成的棒次分。開團後 6 小時沒人打第一棒就取消。
- 把 `town.expedition.enabled` 關掉後不能再開團或接棒，已打完的棒次到期照算。
- 該看的：職業頁選職業、做便當或工具 → 委託版「訂遠征道具」→ 第二個帳號交貨 → 開遠征 → 兩人輪流接棒 → 結算公告。

### 清掉重來

```bash
docker rm -f bibi-test-mongo
```

再執行上面第 5 步。

## 正式開鎮（自動）

> 合併到 `master` 會直接部署正式機。

開鎮時間寫在 `config/town.json` 的 `town.openAt`（台灣時間 2027/1/8 12:00）。時間到之前部署沒關係，玩法不變，只有開發者與 `TOWN_TESTER_IDS` 能進 `/鎮`；其他人打 `/鎮` 會看到開張時間，`/成就` 會多出還沒解鎖的「逼逼鎮」稱號。開放前試玩動到的是**真實資料**（素材、逼幣會真的增減），要隨便玩請用上面的測試機器人。

時間一到，機器人自己會：

1. 把舊玩法導向 `/鎮`，改版規則一起生效。不用重啟，也不用開維修模式。
2. 發放補償：冷卻券與體力藥水按商店原價折成逼幣；連續通行證換行動力補給（買的每張 5 個、其他 2 個）；本期已完成未領的舊任務代領；發「逼逼鎮元老」稱號。
3. 10 分鐘後再收尾一次，補處理開鎮瞬間才拿到的舊道具。

應發的補償會先記在玩家資料裡，入帳後才劃掉，所以發到一半斷線或重啟會接著補完，不會少發也不會重複發。失敗會自動重試，間隔從 1 分鐘拉長到最多 30 分鐘；發完與失敗時都會私訊 `DEVELOPER_IDS`。備份明細寫在 `DATA_DIR`，含使用者 ID，不要放進 git。log 用 `docker logs bbbot 2>&1 | grep TOWN` 看。

### 開鎮前先看補償金額

只試算、不寫入：

```bash
docker exec bbbot node dist/scripts/townMigrate.js
```

### 延後或取消

在正式機 `.env` 設 `TOWN_OPEN_AT`，再執行 `docker compose up -d bot`（只用 `restart` 不會重讀 `.env`）：

- 延後：`TOWN_OPEN_AT=2027-01-15T12:00:00+08:00`
- 先不開：`TOWN_OPEN_AT=never`

時間一定要寫成上面的格式並帶 `+08:00`。寫法不對就不會開，機器人啟動時會私訊開發者；啟動 log 也會印出解讀後的台灣時間。

開鎮後也可以用同一個方法關回去，但已經折抵的舊道具不會退回來。要重新開鎮時填一個新的 `TOWN_OPEN_AT`，關閉期間玩家又拿到的舊道具會再折抵一次；沿用同一個時間則不會，要手動跑 `docker exec bbbot node dist/scripts/townMigrate.js --apply`。

### 公會商店與我請客

公會商店 2027/1/22 12:00 自動開張（`config/guild_shop.json` 的 `openAt`）。我請客預定 2/26，`config/feast.json` 先留 `never`：一填時間指令就會註冊，等上線前那次部署再填。要試玩就在 `.env.test` 加：

```bash
GUILD_SHOP_OPEN_AT=2026-01-01T00:00:00+08:00
FEAST_OPEN_AT=2026-01-01T00:00:00+08:00
```

- 公會商店：`/公會 資訊` 面板的「公會商店」按鈕。入會要滿 72 小時，測試時可以直接改資料庫裡成員的 `joined_at`。
- 我請客：`/活動 請客`。沒排時間前這個指令不會註冊。上菜要 5 個帳號入座，人不夠可以先把 `feast.json` 菜色的 `need` 改小（不要 commit）。
- 正式上線就是把 `openAt` 改成含時區的時間（例：`2027-01-22T12:00:00+08:00`）再部署；臨時延後可以在正式機 `.env` 設同名變數再重啟。

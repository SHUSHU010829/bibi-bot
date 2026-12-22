// server config：guild ID 與開發者白名單從環境變數讀（避免公開 repo 直接寫死）。
// 其餘 channel / role ID 屬於公開識別碼，留在 server.json。
import base from "./server.json";

const parseList = (raw: string | undefined): string[] =>
  (raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

// serverId 來自環境變數，執行期一定有（啟動時 index.ts 會檢查），所以不讓它帶 undefined
// 汙染全專案 270 處 config 讀取端。
const server = {
  ...base,
  serverId: process.env.GUILD_ID as string,
  developersId: parseList(process.env.DEVELOPER_IDS),
};

export = server;

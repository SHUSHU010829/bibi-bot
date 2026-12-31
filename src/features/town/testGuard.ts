// 測試機器人啟動前的檢查：只准接本機、而且是空的或自己建立過的資料庫。

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isLocalMongoUri(uri: string): boolean {
  const match = /^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/.exec(uri);
  if (!match) return false;
  return match[1].split(",").every((host) => LOCAL_HOSTS.has(host.replace(/:\d+$/, "")));
}

/** 回傳擋下的原因；null 代表可以啟動 */
export function envProblem(env: Record<string, string | undefined>): string | null {
  for (const key of ["BOT_TOKEN", "GUILD_ID", "MONGO_URI", "DEVELOPER_IDS"]) {
    if (!env[key]) return `.env.test 缺少 ${key}`;
  }
  if (!isLocalMongoUri(env.MONGO_URI as string)) return "MONGO_URI 只能指向本機（127.0.0.1 或 localhost）";
  return null;
}

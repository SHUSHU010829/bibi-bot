// 測試用：config 在載入時讀 GUILD_ID，所以要排在其他 import 之前。
process.env.GUILD_ID ||= "111111111111111111";

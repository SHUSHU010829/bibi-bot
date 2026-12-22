// express 的 Request 擴充：requireAdmin 通過後會在 req.admin 掛上管理者身分，
// 後面的 handler（adminMe / adminUsersApi / adminCronApi / withAudit…）都讀它。
//
// 宣告為「必填」而非 optional 是刻意的，與 src/types/client.d.ts 同一套理由：
// 所有讀 req.admin 的 handler 都掛在 requireAdmin 之後（router.use(requireAdmin)
// 或同一條 route 的前一個 middleware），沒通過就不會進到 handler。

import type { GuildMember } from "discord.js";

declare global {
  namespace Express {
    interface Request {
      admin: {
        userId: string;
        guildId: string;
        isOwner: boolean;
        member: GuildMember;
      };
    }
  }
}

export {};

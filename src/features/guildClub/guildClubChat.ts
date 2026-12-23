import { ChannelType } from "discord.js";
import type { Client, PrivateThreadChannel, TextChannel } from "discord.js";
import { guildClub } from "../../config";
import { fields } from "../../types/mongo";
import type { GuildClub } from "../../types/db";
import logger = require("../../utils/logger");

// 公會聊天串：每個公會自動建立一條 Private Thread 當內部聊天室。
// 加入 / 退會 / 解散都會自動同步 thread members 與發送提示訊息。
//
// thread.invitable: false → 成員無法自行拉外人，必須走幹部審核流程，bot 才會加人。
//
// 所有操作對主流程非阻擋（呼叫端用 .catch(() => {}) 包），建串失敗只記 log。

/** config/guild_club.json 的 chatThread */
interface ChatThreadCfg {
  enabled?: boolean;
  parentChannelId?: string | null;
  autoArchiveDuration?: number;
}

/** 建串 / 加人只需要公會的這幾個欄位，呼叫端常只有剛 insert 的字面值 */
type ClubLike = Pick<
  GuildClub,
  "guild_club_id" | "name" | "level" | "max_members"
> &
  Partial<Pick<GuildClub, "chat_thread_id">>;

const cfg = (): ChatThreadCfg => guildClub?.chatThread || {};

export const isEnabled = (): boolean => !!cfg().enabled;

const parentChannelId = (): string | null => cfg().parentChannelId || null;

// config 寫的是分鐘數，discord.js 只收那四個合法值；config 填錯是設定的事，不在這裡擋
const autoArchiveDuration = () =>
  (cfg().autoArchiveDuration || 1440) as 60 | 1440 | 4320 | 10080;

const threadName = (clubName: string): string => `🏛️ ${clubName}`;

async function fetchExistingThread(
  client: Client,
  club: ClubLike,
): Promise<PrivateThreadChannel | null> {
  if (!club?.chat_thread_id) return null;
  const fetched = await client.channels
    .fetch(club.chat_thread_id)
    .catch(() => null);
  if (!fetched) return null;
  // chat_thread_id 一定指向 thread；不另外做 isThread() 防禦，維持原本「拿到什麼就用什麼」
  const thread = fetched as PrivateThreadChannel;
  if (thread.archived) {
    const ok = await thread.setArchived(false).catch(() => null);
    if (!ok) return null;
  }
  return thread as PrivateThreadChannel;
}

async function createThread(
  client: Client,
  club: ClubLike,
): Promise<PrivateThreadChannel | null> {
  const parentId = parentChannelId();
  if (!parentId) return null;
  const parent = await client.channels.fetch(parentId).catch(() => null);
  if (!parent) return null;

  const thread = await (parent as TextChannel).threads
    .create({
      name: threadName(club.name),
      type: ChannelType.PrivateThread,
      autoArchiveDuration: autoArchiveDuration(),
      invitable: false,
      reason: `公會聊天串：${club.name}`,
    })
    .catch((e: Error) => {
      logger.warn(`[GUILD_CHAT] 建串失敗（${club.name}）：${e.message}`);
      return null;
    });
  if (!thread) return null;

  await client.guildsClubCollection
    .updateOne(
      { guild_club_id: club.guild_club_id },
      {
        $set: fields<GuildClub>({
          chat_thread_id: thread.id,
          chat_thread_created_at: new Date(),
        }),
      },
    )
    .catch(() => {});

  await thread
    .send({
      content:
        `📌 **${club.name}** 公會聊天室\n` +
        `等級 Lv.${club.level || 1}・最大成員 ${club.max_members || "?"}\n` +
        `-# 自己人聊天的地方，有事可以直接 @ 會長`,
    })
    .then((m) => m.pin().catch(() => {}))
    .catch(() => {});

  return thread as unknown as PrivateThreadChannel;
}

export async function ensureThread(
  client: Client,
  club: ClubLike | null | undefined,
): Promise<PrivateThreadChannel | null> {
  if (!isEnabled()) return null;
  if (!club) return null;
  const existing = await fetchExistingThread(client, club);
  if (existing) return existing;
  return createThread(client, club);
}

const WELCOME_BY_SOURCE: Record<string, (uid: string) => string> = {
  create: (uid) => `🎉 公會創立！歡迎會長 <@${uid}> 開拓新天地`,
  invite: (uid) =>
    `🎊 <@${uid}> 接受邀請加入公會！這裡是大家聊天的地方，有任何問題都可以提出來～`,
  apply: (uid) =>
    `✅ <@${uid}> 通過申請加入公會！這裡是大家聊天的地方，有任何問題都可以提出來～`,
};

export async function addMemberWithWelcome(
  client: Client,
  {
    club,
    userId,
    source,
  }: { club: ClubLike; userId: string; source: string },
): Promise<void> {
  if (!isEnabled()) return;
  const thread = await ensureThread(client, club);
  if (!thread) return;

  await thread.members.add(userId).catch((e: Error) => {
    logger.warn(`[GUILD_CHAT] 加成員失敗（${userId}）：${e.message}`);
  });

  const buildMsg =
    WELCOME_BY_SOURCE[source] || ((uid: string) => `👋 <@${uid}> 加入公會！`);
  await thread
    .send({
      content: buildMsg(userId),
      allowedMentions: { users: [userId] },
    })
    .catch((e: Error) => {
      logger.warn(`[GUILD_CHAT] 歡迎訊息失敗：${e.message}`);
    });
}

export async function removeMember(
  client: Client,
  {
    club,
    userId,
    reason,
  }: { club: ClubLike | null | undefined; userId: string; reason: string },
): Promise<void> {
  if (!isEnabled()) return;
  if (!club?.chat_thread_id) return;
  const fetched = await client.channels
    .fetch(club.chat_thread_id)
    .catch(() => null);
  if (!fetched) return;
  const channel = fetched as PrivateThreadChannel;

  const text =
    reason === "kick"
      ? `👢 <@${userId}> 已被移出公會`
      : `🚪 <@${userId}> 離開了公會`;
  await channel
    .send({ content: text, allowedMentions: { users: [] } })
    .catch(() => {});

  await channel.members.remove(userId).catch(() => {});
}

export async function archiveOnDisband(
  client: Client,
  club: ClubLike | null | undefined,
  extraNote?: string,
): Promise<void> {
  if (!isEnabled()) return;
  if (!club?.chat_thread_id) return;
  const fetched = await client.channels
    .fetch(club.chat_thread_id)
    .catch(() => null);
  if (!fetched) return;
  const channel = fetched as PrivateThreadChannel;

  await channel
    .send({
      content:
        `🔒 公會 **${club.name}** 已解散` +
        (extraNote ? `（${extraNote}）` : "") +
        `，本聊天室將被封存。`,
    })
    .catch(() => {});
  await channel.setLocked(true).catch(() => {});
  await channel.setArchived(true).catch(() => {});
}

import type { AttachmentBuilder, ContainerBuilder, GuildMember, User } from "discord.js";

/** /檔案 永遠以本人、公開訊息呈現，所以 target 一定是呼叫者本人。 */
export interface ProfileViewArgs {
  target: User;
  member: GuildMember | null;
  guildId: string;
}

/** 每個分頁 view 的回傳：Components V2 容器，或只有一行純文字的錯誤 / 空狀態。
 *  render.wrapPayload() 會把後者自動包成 Container，所以兩種都能直接送出。 */
export type ProfileView =
  | { content: string; useV2?: undefined; components?: undefined; files?: undefined }
  | {
      useV2: true;
      components: ContainerBuilder[];
      files?: AttachmentBuilder[];
      content?: undefined;
    };

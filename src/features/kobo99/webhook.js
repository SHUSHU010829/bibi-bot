const axios = require("axios");
const {
  ContainerBuilder,
  TextDisplayBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
} = require("discord.js");

const DESCRIPTION_MAX = 4000;
const TITLE_MAX = 256;

const truncate = (text, max) =>
  !text || text.length <= max ? text : text.slice(0, max - 1) + "…";

const buildPayload = ({ books, messageText }) => ({
  content: messageText,
  embeds: books.slice(0, 10).map((b) => {
    const embed = { title: truncate(b.title, TITLE_MAX) };
    const link = b.url || b.twUrl;
    if (link) embed.url = link;
    const author = formatAuthor(b.author);
    if (author) embed.author = { name: truncate(author, 256) };
    if (b.description) embed.description = truncate(b.description, DESCRIPTION_MAX);
    if (b.cover) embed.image = { url: b.cover };
    return embed;
  }),
  allowed_mentions: { parse: [] },
});

const postToWebhook = async (webhookUrl, payload, { timeoutMs = 15000 } = {}) => {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await axios.post(webhookUrl, payload, {
      params: { wait: true },
      timeout: timeoutMs,
      validateStatus: () => true,
    });
    if (res.status >= 200 && res.status < 300) return;
    if (res.status === 429 && attempt === 0) {
      const waitSec = Number(res.data?.retry_after) || 2;
      await new Promise((r) => setTimeout(r, Math.min(waitSec, 30) * 1000));
      continue;
    }
    throw new Error(`Discord webhook 回應 ${res.status}: ${JSON.stringify(res.data).slice(0, 300)}`);
  }
};

// 「由 長谷川英祐@著， 陳朕疆@譯」→「長谷川英祐 著，陳朕疆 譯」
const formatAuthor = (author) =>
  author
    ? author
        .replace(/^由\s*/, "")
        .replace(/\s*[@＠]\s*/g, " ")
        .replace(/\s*[,，]\s*/g, "，")
        .trim()
    : null;

const escapeLinkText = (text) => text.replace(/([\[\]])/g, "\\$1");

// Components V2 容器：和 embed 不同，看訊息的人不能用 X 把它收掉
const buildContainers = ({ books, messageText }) => {
  const header = new TextDisplayBuilder().setContent(messageText);
  // Discord 限制：一則訊息最多 40 個元件、文字合計 4000 字，所以最多 5 本並平分簡介長度
  const picked = books.slice(0, 5);
  const descMax = Math.floor(3000 / Math.max(picked.length, 1));
  const containers = picked.map((b) => {
    const title = `《${escapeLinkText(b.title)}》`;
    const link = b.url || b.twUrl;
    const lines = [link ? `### [${title}](${link})` : `### ${title}`];
    const author = formatAuthor(b.author);
    if (author) lines.push(`-# ${author}`);
    if (b.description) lines.push("", truncate(b.description, descMax));

    const container = new ContainerBuilder().addTextDisplayComponents(
      new TextDisplayBuilder().setContent(lines.join("\n"))
    );
    if (b.cover) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(b.cover))
      );
    }
    return container;
  });
  return [header, ...containers];
};

// 用 bot 自己的身分發到指定頻道
const postToChannel = async (client, channelId, { books, messageText }) => {
  const channel = await client.channels.fetch(channelId);
  if (!channel || !channel.isTextBased()) {
    throw new Error(`99 書單推播頻道 ${channelId} 不存在或不是文字頻道`);
  }
  await channel.send({
    components: buildContainers({ books, messageText }),
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
};

module.exports = { buildPayload, buildContainers, formatAuthor, postToWebhook, postToChannel };

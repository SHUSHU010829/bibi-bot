const axios = require("axios");

const DESCRIPTION_MAX = 4000;
const TITLE_MAX = 256;

const truncate = (text, max) =>
  !text || text.length <= max ? text : text.slice(0, max - 1) + "…";

const buildPayload = ({ books, messageText }) => ({
  content: messageText,
  embeds: books.slice(0, 10).map((b) => {
    const embed = { title: truncate(b.title, TITLE_MAX) };
    if (b.twUrl) embed.url = b.twUrl;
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

// 用 bot 自己的身分發到指定頻道（discord.js 的參數名稱和 webhook API 不同）
const postToChannel = async (client, channelId, payload) => {
  const channel = await client.channels.fetch(channelId);
  if (!channel || !channel.isTextBased()) {
    throw new Error(`Kobo99 推播頻道 ${channelId} 不存在或不是文字頻道`);
  }
  await channel.send({
    content: payload.content,
    embeds: payload.embeds,
    allowedMentions: { parse: [] },
  });
};

module.exports = { buildPayload, postToWebhook, postToChannel };

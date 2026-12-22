import { DateTime } from "luxon";
import { AttachmentBuilder } from "discord.js";

import getStraw = require("./getStraw");
import getLunarInfo = require("./getLunarInfo");
import findNextSpecialDay = require("./findNextSpecialDay");
import buildCardData = require("./buildCardData");
import generateMorningCard = require("./generateMorningCard");

async function buildMorningPayload({ timezone }: { timezone: string }) {
  const now = DateTime.now().setZone(timezone);
  const strawResult = await getStraw();
  const lunarInfo = await getLunarInfo(now.year, now.month, now.day);
  const { nextSpecialDay, daysUntilSpecialDay } = findNextSpecialDay(
    now,
    timezone
  );

  const cardData = buildCardData({
    now,
    lunarInfo,
    strawResult,
    nextSpecialDay,
    daysUntilSpecialDay,
  });

  const pngBuffer = await generateMorningCard(cardData);
  const fileName = `morning-${cardData.serialNo}.png`;
  const attachment = new AttachmentBuilder(pngBuffer, { name: fileName });

  return { cardData, pngBuffer, attachment, fileName };
}

export = buildMorningPayload;

import OpenCC = require("opencc-js");
import logger = require("./logger");

// 大陸簡體 → 臺灣正體（含慣用詞轉換）
const converter = OpenCC.Converter({ from: "cn", to: "tw" });

export = async (text: string): Promise<{ text: string } | null> => {
  try {
    return { text: converter(text) };
  } catch (error) {
    logger.error(
      `An error occurred inside the changeTraditional:\n${error}`);
    return null;
  }
};

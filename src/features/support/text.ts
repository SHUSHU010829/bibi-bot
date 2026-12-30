/** 依字元切，不會切在表情符號中間變成壞字（Discord 會整則拒收）。 */
export const clip = (text: string, max: number) => [...text].slice(0, max).join("");
export const clipStart = (text: string, max: number) => [...text].slice(-max).join("");

/** 拿掉連結，只留文字：AI 或玩家寫的內容都不能在機器人的訊息裡變成可以點的網址。 */
export const withoutLinks = (text: string) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(?:\w+:\/\/|discord\.gg\/)\S+/gi, "")
    .replace(/\]\(/g, "] (")
    .trim();

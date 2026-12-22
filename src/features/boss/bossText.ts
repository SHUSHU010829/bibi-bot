// 魔王系統的文案模板替換：config 的訊息字串裡寫 {name} / {damage} 這種佔位符，
// 由這支統一代換。原本 bossSkills / bossBars / bossPlayerEvents / bossTreasure
// 各抄了一份一模一樣的實作。

/** 代換 tpl 裡的 {key}。tpl 為空時回 null（呼叫端一律用 filter(Boolean) 濾掉）。 */
export function fmt(tpl: string, vars: Record<string, string | number>): string;
export function fmt(
  tpl: string | null | undefined,
  vars: Record<string, string | number>,
): string | null;
export function fmt(
  tpl: string | null | undefined,
  vars: Record<string, string | number>,
): string | null {
  if (!tpl) return null;
  let out = tpl;
  for (const [k, v] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{${k}\\}`, "g"), v as string);
  }
  return out;
}

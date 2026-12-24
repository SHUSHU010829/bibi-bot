import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBoard } from "./commissionView";

const customIds = (node: unknown, out: string[] = []): string[] => {
  if (Array.isArray(node)) node.forEach((n) => customIds(n, out));
  else if (node && typeof node === "object") {
    const id = (node as { custom_id?: string }).custom_id;
    if (id) out.push(id);
    Object.values(node).forEach((n) => customIds(n, out));
  }
  return out;
};

test("委託版每一頁的 customId 都不重複", () => {
  for (const tab of ["svc", "wants"] as const) {
    for (let page = 0; page < 3; page += 1) {
      const ids = customIds(buildBoard("1", { tab, page, pages: 3, services: [], wants: [] }).toJSON());
      assert.equal(new Set(ids).size, ids.length, `${tab} ${page}: ${ids.join(" ")}`);
    }
  }
});

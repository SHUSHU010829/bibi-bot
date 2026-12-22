import "colors";

// 先把算圖 worker 與字型暖起來，不要讓第一個玩家付冷啟成本（見 utils/cardRenderer.js）。
import { warmUp } from "../../utils/cardRenderer";
import { errMessage } from "../../utils/errorInfo";

async function cardRendererWarmUp() {
  const t = Date.now();
  try {
    await warmUp();
    console.log(`[READY] card render worker 已暖機（${Date.now() - t}ms）`.green);
  } catch (e) {
    console.log(`[WARN] card render worker 暖機失敗：${errMessage(e)}`.yellow);
  }
}

export = cardRendererWarmUp;

import { feast } from "../../config";
import { parseOpenAt } from "../town/access";

export function feastOpenAt(): number | null {
  return parseOpenAt((process.env.FEAST_OPEN_AT || feast.openAt).trim());
}

export function isFeastLive(): boolean {
  const at = feastOpenAt();
  return feast.enabled && at !== null && Date.now() >= at;
}

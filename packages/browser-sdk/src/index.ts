export * from "./types.js";
export { AshkarClient } from "./client.js";
export { AshkarSpan, AshkarTransaction } from "./performance.js";
export { ReplayRecorder } from "./replay.js";

import type { AshkarOptions } from "./types.js";
import { AshkarClient } from "./client.js";

export function init(options: AshkarOptions): AshkarClient {
  return new AshkarClient(options);
}

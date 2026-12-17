import { init } from "@ashkarhq/browser";
import type { AshkarClient } from "@ashkarhq/browser";
import type { AshkarOptions } from "@ashkarhq/browser";

export type NextClientOptions = AshkarOptions;
export function initNextClient(options: NextClientOptions): AshkarClient {
  return init(options);
}

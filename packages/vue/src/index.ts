import type { App } from "vue";
import type { AshkarClient } from "@ashkarhq/browser";

export function installVue(app: App, client: AshkarClient): void {
  const existingHandler = app.config.errorHandler;
  app.config.errorHandler = (error, instance, info) => {
    client.setContext("vue", { info, component: instance?.$options?.name });
    void client.captureException(error instanceof Error ? error : new Error(String(error)));
    existingHandler?.(error, instance, info);
  };
}

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AshkarExceptionFilter,
  AshkarInterceptor,
  AshkarModule,
  AshkarService,
} from "../src/index.ts";

function fakeClient() {
  const calls = [];
  return {
    calls,
    captureException(error, options) {
      calls.push({ error, options });
      return Promise.resolve("event");
    },
    captureMessage(message) {
      calls.push({ message });
      return Promise.resolve("event");
    },
    setTag() {},
    setContext() {},
    setUser() {},
    addBreadcrumb() {},
    startTransaction(options) {
      calls.push({ transaction: options });
      return {
        finish(status) {
          calls.push({ status });
        },
      };
    },
    flush() {
      calls.push({ flush: true });
      return Promise.resolve();
    },
    close() {
      calls.push({ close: true });
      return Promise.resolve();
    },
  };
}

test("forRoot and forRootAsync expose dynamic module metadata", () => {
  const root = AshkarModule.forRoot({ projectKey: "server" });
  assert.equal(root.module, AshkarModule);
  assert.equal(root.global, true);
  const asyncRoot = AshkarModule.forRootAsync({
    useFactory: async () => ({ projectKey: "server" }),
    imports: ["ConfigModule"],
  });
  assert.equal(asyncRoot.imports[0], "ConfigModule");
  assert.equal(asyncRoot.providers.length > 0, true);
});

test("interceptor captures success and failed controller execution", async () => {
  const client = fakeClient();
  const interceptor = new AshkarInterceptor(client);
  const context = {
    switchToHttp: () => ({
      getRequest: () => ({ method: "GET", originalUrl: "/users" }),
      getResponse: () => ({ statusCode: 200 }),
    }),
    getClass: () => ({ name: "UsersController" }),
    getHandler: () => ({ name: "list" }),
  };
  const value = await interceptor.intercept(context, { handle: () => Promise.resolve("ok") });
  assert.equal(value, "ok");
  assert.equal(
    client.calls.some((call) => call.status === "ok"),
    true,
  );
  await assert.rejects(() =>
    interceptor.intercept(context, { handle: () => Promise.reject(new Error("boom")) }),
  );
  assert.equal(
    client.calls.some((call) => call.options?.mechanism === "nestjs"),
    true,
  );
});

test("exception filter captures then delegates to the configured responder", () => {
  const client = fakeClient();
  let delegated = false;
  const filter = new AshkarExceptionFilter(client, {
    delegate: () => {
      delegated = true;
    },
  });
  filter.catch(new Error("boom"), {
    switchToHttp: () => ({
      getRequest: () => ({ method: "POST", originalUrl: "/orders" }),
      getResponse: () => ({ statusCode: 500 }),
    }),
  });
  assert.equal(delegated, true);
  assert.equal(client.calls[0].options.handled, false);
});

test("service flushes during application shutdown", async () => {
  const client = fakeClient();
  const service = new AshkarService(client);
  await service.onApplicationShutdown();
  assert.deepEqual(client.calls.slice(-2), [{ flush: true }, { close: true }]);
});

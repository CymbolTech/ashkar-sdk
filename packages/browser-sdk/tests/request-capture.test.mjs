import assert from "node:assert/strict";
import test from "node:test";
import { httpErrorRequest } from "../src/utils.ts";
import { instrumentXhr } from "../src/xhr.ts";

// Mimics the browser rule that an `on<event>` handler runs in the order it was first assigned
// relative to addEventListener listeners.
class FakeXhr extends EventTarget {
  status = 0;
  headers = {};
  open() {}
  send() {}
  setRequestHeader(name, value) {
    this.headers[name] = value;
  }
  set onloadend(handler) {
    this.addEventListener("loadend", handler);
  }
  respond(status) {
    this.status = status;
    this.dispatchEvent(new Event("loadend"));
  }
}

function instrument(log, overrides = {}) {
  return instrumentXhr(FakeXhr.prototype, {
    isOwnRequest: () => false,
    traceparent: () => undefined,
    startTiming: () => undefined,
    onStart: (request) => log.push({ phase: "start", ...request }),
    onEnd: (request) => log.push({ phase: "end", ...request }),
    ...overrides,
  });
}

test("an XHR response is recorded before an axios-style onloadend handler runs", () => {
  const log = [];
  const restore = instrument(log);
  try {
    const xhr = new FakeXhr();
    let seenByLibrary;
    xhr.open("post", "https://api.example.test/orders/report?token=secret");
    // axios assigns onloadend after open() and rejects inside it; the app reports at once.
    xhr.onloadend = () => {
      seenByLibrary = log.map((entry) => `${entry.phase}:${entry.status ?? ""}`);
    };
    xhr.send();
    xhr.respond(500);

    assert.deepEqual(seenByLibrary, ["start:", "end:500"]);
    assert.equal(log[1].method, "POST");
    assert.equal(log[1].url, "https://api.example.test/orders/report");
  } finally {
    restore();
  }
});

test("a reused XHR records one end per send", () => {
  const log = [];
  const restore = instrument(log);
  try {
    const xhr = new FakeXhr();
    xhr.open("GET", "https://api.example.test/a");
    xhr.send();
    xhr.respond(200);
    xhr.open("GET", "https://api.example.test/b");
    xhr.send();
    xhr.respond(404);

    assert.deepEqual(
      log.map((entry) => `${entry.phase} ${entry.url} ${entry.status ?? ""}`.trim()),
      [
        "start https://api.example.test/a",
        "end https://api.example.test/a 200",
        "start https://api.example.test/b",
        "end https://api.example.test/b 404",
      ],
    );
  } finally {
    restore();
  }
});

test("the SDK's own XHR requests are not recorded", () => {
  const log = [];
  const restore = instrument(log, { isOwnRequest: () => true });
  try {
    const xhr = new FakeXhr();
    xhr.open("POST", "https://ingest.example.test/api/events");
    xhr.send();
    xhr.respond(202);
    assert.deepEqual(log, []);
  } finally {
    restore();
  }
});

test("an axios error names the request, status and method without the query string", () => {
  const error = Object.assign(new Error("Request failed with status code 500"), {
    name: "AxiosError",
    isAxiosError: true,
    config: {
      baseURL: "https://api.example.test/v1/",
      url: "/orders/report?token=secret",
      method: "post",
    },
    response: { status: 500 },
  });
  assert.deepEqual(httpErrorRequest(error), {
    url: "https://api.example.test/v1/orders/report",
    method: "POST",
    statusCode: 500,
  });
});

test("an axios network error has no status and an absolute URL ignores baseURL", () => {
  const error = Object.assign(new Error("Network Error"), {
    isAxiosError: true,
    config: { baseURL: "https://api.example.test", url: "https://cdn.example.test/file" },
  });
  assert.deepEqual(httpErrorRequest(error), {
    url: "https://cdn.example.test/file",
    method: "GET",
    statusCode: undefined,
  });
});

test("ordinary errors carry no request", () => {
  assert.equal(httpErrorRequest(new Error("boom")), undefined);
  assert.equal(httpErrorRequest({ isAxiosError: true }), undefined);
  assert.equal(httpErrorRequest("text"), undefined);
});

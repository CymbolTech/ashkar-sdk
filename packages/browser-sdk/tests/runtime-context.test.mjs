import assert from "node:assert/strict";
import test from "node:test";
import { browserContext, scrub } from "../src/utils.ts";

function replaceGlobal(name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  return () => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  };
}

test("browser context ignores Chromium GREASE brands with punctuation", () => {
  const restoreWindow = replaceGlobal("window", {
    devicePixelRatio: 1,
    innerWidth: 1440,
    innerHeight: 900,
    location: new URL("https://example.test/profile"),
    screen: {
      width: 1920,
      height: 1080,
      availWidth: 1920,
      availHeight: 1040,
      colorDepth: 24,
      pixelDepth: 24,
    },
  });
  const restoreNavigator = replaceGlobal("navigator", {
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36",
    userAgentData: {
      brands: [
        { brand: "Chromium", version: "152" },
        { brand: "Not?A_Brand", version: "24" },
        { brand: "Google Chrome", version: "152" },
      ],
      mobile: false,
      platform: "Linux",
    },
    language: "en-US",
    languages: ["en-US"],
    platform: "Linux x86_64",
    vendor: "Google Inc.",
    onLine: true,
    cookieEnabled: true,
    doNotTrack: "1",
    hardwareConcurrency: 8,
    maxTouchPoints: 0,
  });
  const restoreDocument = replaceGlobal("document", {
    title: "Profile",
    referrer: "",
    visibilityState: "visible",
  });

  try {
    const context = browserContext();
    assert.equal(context.browser.name, "Google Chrome");
    assert.equal(context.browser.version, "152");
    assert.equal(context.os.name, "Linux");
  } finally {
    restoreDocument();
    restoreNavigator();
    restoreWindow();
  }
});

test("privacy scrub keeps runtime booleans while filtering a customer mobile field", () => {
  assert.deepEqual(
    scrub({
      contexts: { browser: { cookieEnabled: true, userAgentData: { mobile: false } } },
      profile: { mobile: "+98 912 000 0000" },
    }),
    {
      contexts: { browser: { cookieEnabled: true, userAgentData: { mobile: false } } },
      profile: { mobile: "[Filtered]" },
    },
  );
});

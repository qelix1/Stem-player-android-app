import assert from "node:assert/strict";
import test from "node:test";

import {
  getDefaultApiBaseUrl,
  normalizeBaseUrl,
} from "../src/api/client.ts";

test("normalizeBaseUrl trims spaces and trailing slashes", () => {
  assert.equal(
    normalizeBaseUrl("  http://192.168.1.10:8000///  "),
    "http://192.168.1.10:8000"
  );
});

test("getDefaultApiBaseUrl picks 10.0.2.2 for Android and localhost otherwise", () => {
  const prev = process.env.EXPO_PUBLIC_API_URL;
  delete process.env.EXPO_PUBLIC_API_URL;
  try {
    assert.equal(getDefaultApiBaseUrl("android"), "http://10.0.2.2:8000");
    assert.equal(getDefaultApiBaseUrl("ios"), "http://localhost:8000");

    process.env.EXPO_PUBLIC_API_URL = "http://192.168.0.50:8000/";
    assert.equal(getDefaultApiBaseUrl("android"), "http://192.168.0.50:8000");
  } finally {
    if (prev !== undefined) {
      process.env.EXPO_PUBLIC_API_URL = prev;
    } else {
      delete process.env.EXPO_PUBLIC_API_URL;
    }
  }
});

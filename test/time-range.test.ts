import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { defaultTimeRange } from "../src/core/time.js";

describe("defaultTimeRange", () => {
  it("anchors the 24 hour window to a historical end with an offset", () => {
    assert.deepEqual(defaultTimeRange("2023-01-02T06:00:00+08:00"), {
      start: "2022-12-31T22:00:00Z",
      end: "2023-01-01T22:00:00Z",
    });
  });

  it("crosses a leap day without losing a day", () => {
    assert.equal(defaultTimeRange("2024-03-01T00:00:00Z").start, "2024-02-29T00:00:00Z");
  });

  it("still ends at the current time when no end is provided", () => {
    const before = Date.now() - 1000;
    const { start, end } = defaultTimeRange();
    assert.ok(Date.parse(end) >= before && Date.parse(end) <= Date.now());
    assert.equal(Date.parse(end) - Date.parse(start), 86400000);
  });
});

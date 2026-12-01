import { describe, expect, test } from "vitest";
import { formatWhen, lastSyncLine, startedBy } from "./sync-text.js";

const idle = {
  running: false,
  runningSince: null,
  lastSucceededAt: null,
  lastRun: null,
};

describe("lastSyncLine", () => {
  test("before any sync", () => {
    expect(lastSyncLine(idle)).toBe("Not synced from HRT yet.");
  });

  test("while one runs", () => {
    expect(
      lastSyncLine({
        ...idle,
        running: true,
        runningSince: "2026-12-01T06:00:00.000Z",
      }),
    ).toBe("Syncing from HRT…");
  });

  test("after a success, in the viewer's time", () => {
    expect(
      lastSyncLine(
        { ...idle, lastSucceededAt: "2026-12-01T06:14:00.000Z" },
        "Australia/Brisbane",
      ),
    ).toBe("Synced from HRT on 1 Dec 2026, 4:14 pm.");
  });
});

describe("formatWhen", () => {
  test("uses the viewer's time zone", () => {
    expect(formatWhen("2026-12-01T06:14:00.000Z", "Australia/Perth")).toBe(
      "1 Dec 2026, 2:14 pm",
    );
  });
});

describe("startedBy", () => {
  test("names the daily sync, or the admin who pressed Sync now", () => {
    expect(startedBy("system")).toBe("the daily sync");
    expect(startedBy("admin@example.org")).toBe("admin@example.org");
  });
});

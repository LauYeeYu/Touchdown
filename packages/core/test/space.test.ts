import { setLocale } from "@touchdown/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { byteSize, spacePartName, spaceParts } from "../src/view/space.ts";

afterEach(async () => {
  await setLocale("en-GB");
});

const MB = 1024 * 1024;

describe("the space the log takes", () => {
  it("puts each directory into its part, largest first, other files last", () => {
    const space = spaceParts({ "": 2_000, tables: 3 * MB, private: MB, tracks: 40 * MB, photos: 1200 * MB, backups: 9 * MB, inbox: 30 * MB, attachments: MB, checks: 0 });
    expect(space.parts).toEqual([
      { part: "photos", bytes: 1200 * MB },
      { part: "tracks", bytes: 40 * MB },
      { part: "backups", bytes: 9 * MB },
      { part: "log", bytes: 4 * MB + 2_000 },
      { part: "other", bytes: 31 * MB },
    ]);
    expect(space.total).toBe(1284 * MB + 2_000);
    expect(space.parts.map((p) => spacePartName(p.part))).toEqual(["Photos", "Recorded tracks", "Daily backups", "Log", "Other files"]);
  });

  it("writes sizes as Google Drive does, 1 GB being 1,024 MB", () => {
    expect(byteSize(0)).toBe("0\u00a0KB");
    expect(byteSize(300)).toBe("1\u00a0KB");
    expect(byteSize(640 * 1024)).toBe("640\u00a0KB");
    expect(byteSize(38.4 * MB)).toBe("38\u00a0MB");
    expect(byteSize(15 * 1024 * MB)).toBe("15\u00a0GB");
    expect(byteSize(2 * 1024 * MB)).toBe("2\u00a0GB");
    expect(byteSize(5 * 1024 * 1024 * MB)).toBe("5\u00a0TB");
  });

  it("names the parts in the interface's language", async () => {
    await setLocale("zh-CN");
    expect([spacePartName("photos"), spacePartName("log"), byteSize(1.5 * 1024 * MB)]).toEqual(["照片", "日志", "1.5\u00a0GB"]);
  });
});

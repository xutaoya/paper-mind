import { assert } from "chai";
import {
  buildMineruCacheKey,
  getMinerUCacheService,
  isCacheRecordFresh,
  parseMineruCacheKey,
  type MineruCacheRecord,
} from "../src/modules/chat/MinerUCacheService.ts";

describe("MinerUCacheService helpers", function () {
  const originalGlobals = new Map<string, unknown>();

  const setGlobal = (name: string, value: unknown): void => {
    if (!originalGlobals.has(name)) {
      originalGlobals.set(name, (globalThis as Record<string, unknown>)[name]);
    }
    (globalThis as Record<string, unknown>)[name] = value;
  };

  afterEach(function () {
    for (const [name, value] of originalGlobals.entries()) {
      if (value === undefined) {
        delete (globalThis as Record<string, unknown>)[name];
      } else {
        (globalThis as Record<string, unknown>)[name] = value;
      }
    }
    originalGlobals.clear();
  });

  it("builds stable cache keys", function () {
    assert.equal(buildMineruCacheKey(1, "ABCD1234"), "1_ABCD1234");
  });

  it("parses valid cache keys and rejects malformed ones", function () {
    assert.deepEqual(parseMineruCacheKey("1_ABCD1234"), {
      libraryID: 1,
      attachmentKey: "ABCD1234",
    });
    assert.deepEqual(parseMineruCacheKey(" 2_KEY_WITH_UNDERSCORE "), {
      libraryID: 2,
      attachmentKey: "KEY_WITH_UNDERSCORE",
    });
    assert.isNull(parseMineruCacheKey(""));
    assert.isNull(parseMineruCacheKey("ABCD1234"));
    assert.isNull(parseMineruCacheKey("abc_1234"));
    assert.isNull(parseMineruCacheKey("1_"));
  });

  it("detects fresh cache records", function () {
    const record: MineruCacheRecord = {
      cacheKey: "1_ABCD1234",
      attachmentKey: "ABCD1234",
      libraryID: 1,
      parentItemKey: "PARENT1",
      title: "Demo",
      fileName: "demo.pdf",
      fileSize: 100,
      fileMtime: 200,
      contentLength: 50,
      parsedAt: 300,
      status: "ready",
    };
    assert.isTrue(isCacheRecordFresh(record, 100, 200));
    assert.isFalse(isCacheRecordFresh(record, 101, 200));
  });

  it("resolves uncached selected cache keys to live PDF attachments", async function () {
    const pdfA = { id: 1, isPDFAttachment: () => true };
    const pdfB = { id: 2, isPDFAttachment: () => true };
    const noteItem = { id: 3, isPDFAttachment: () => false };

    setGlobal("PathUtils", {
      join: (...parts: string[]) => parts.join("/"),
    });
    setGlobal("IOUtils", {
      makeDirectory: async () => undefined,
      exists: async () => false,
      readUTF8: async () => "{}",
    });
    setGlobal("Zotero", {
      DataDirectory: { dir: "/tmp/zotero" },
      Items: {
        getByLibraryAndKey: (libraryID: number, key: string) => {
          if (libraryID === 1 && key === "UNCACHED1") return pdfA;
          if (libraryID === 2 && key === "UNCACHED2") return pdfB;
          if (libraryID === 1 && key === "NOTE1") return noteItem;
          return null;
        },
      },
    });

    const attachments = await getMinerUCacheService().getAttachmentsByCacheKeys(
      ["1_UNCACHED1", "1_UNCACHED1", "2_UNCACHED2", "1_NOTE1", "bad-key"],
    );
    assert.deepEqual(attachments, [pdfA, pdfB]);
  });
});

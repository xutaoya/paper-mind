import { expect } from "chai";
import {
  isZoteroStartupConnectionFailure,
  runStageWithStartupRetry,
} from "../scripts/test-online-release-upgrade.mjs";

describe("online release upgrade runner", function () {
  it("recognizes Zotero RDP startup connection timeouts", function () {
    const output = [
      "ℹ Building version 3.4.0 to .scaffold/build in test mode.",
      "✔ Build finished in 0.268 s.",
      "ERROR  Unable to connect to Zotero. Too many retries.",
      "ERROR  Error: connect ECONNREFUSED 127.0.0.1:41983",
    ].join("\n");

    expect(isZoteroStartupConnectionFailure(output)).to.equal(true);
  });

  it("does not misclassify failures after add-on installation or test completion", function () {
    const afterInstall = [
      "ℹ Installed /repo/.scaffold/build/addon as a temporary add-on",
      "ERROR  Unable to connect to Zotero. Too many retries.",
      "ERROR  Error: connect ECONNREFUSED 127.0.0.1:41983",
    ].join("\n");
    const assertionFailure = [
      "✖ preserves reasoning and semantic data",
      "Test run completed - 2 passed, 1 failed",
    ].join("\n");

    expect(isZoteroStartupConnectionFailure(afterInstall)).to.equal(false);
    expect(isZoteroStartupConnectionFailure(assertionFailure)).to.equal(false);
  });

  it("cleans up and retries once when Zotero fails to accept startup connections", async function () {
    const calls: string[] = [];
    const result = await runStageWithStartupRetry("idempotency", {
      maxAttempts: 2,
      retryDelayMs: 50,
      runAttempt: async (_stage: string, attempt: number) => {
        calls.push(`attempt:${attempt}`);
        if (attempt === 1) {
          return {
            status: 1,
            output:
              "ERROR Unable to connect to Zotero. Too many retries.\nError: connect ECONNREFUSED 127.0.0.1:41983",
          };
        }
        return { status: 0, output: "Test run completed - 3 passed" };
      },
      cleanup: () => {
        calls.push("cleanup");
      },
      wait: async (ms: number) => {
        calls.push(`wait:${ms}`);
      },
    });

    expect(result.status).to.equal(0);
    expect(calls).to.deep.equal([
      "attempt:1",
      "cleanup",
      "wait:50",
      "attempt:2",
    ]);
  });

  it("does not retry when a real test failure occurs", async function () {
    let attempts = 0;
    let cleaned = false;
    const result = await runStageWithStartupRetry("upgrade", {
      maxAttempts: 2,
      retryDelayMs: 50,
      runAttempt: async () => {
        attempts += 1;
        return {
          status: 1,
          output: "Test run completed - 2 passed, 1 failed",
        };
      },
      cleanup: () => {
        cleaned = true;
      },
      wait: async () => {},
    });

    expect(result.status).to.equal(1);
    expect(attempts).to.equal(1);
    expect(cleaned).to.equal(false);
  });
});

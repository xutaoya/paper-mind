import { assert } from "chai";
import {
  detectCodexEnvironment,
  fastVerifyCodexEnvironment,
  getCodexDefaultCandidatePaths,
  isCodexAuthRequiredError,
  isCodexLoggedInStatus,
} from "../src/modules/codex/CodexBinaryService.ts";
import {
  extractCodexAuthUrlFromLine,
  getCodexOfficialInstallCommand,
} from "../src/modules/codex/CodexInstaller.ts";
import type {
  AntigravityEnvironmentSnapshot,
  ProcessSpawner,
  SpawnedProcess,
} from "../src/modules/antigravity/AntigravityTypes.ts";

function createFakeProcess(result: {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}): SpawnedProcess {
  const outListeners: Array<(line: string) => void> = [];
  const errListeners: Array<(line: string) => void> = [];
  return {
    writeStdin: async () => undefined,
    closeStdin: async () => undefined,
    onStdoutLine: (listener) => outListeners.push(listener),
    onStderrLine: (listener) => errListeners.push(listener),
    kill: async () => undefined,
    wait: async () => {
      for (const line of (result.stdout || "").split("\n")) {
        if (line) outListeners.forEach((l) => l(line));
      }
      for (const line of (result.stderr || "").split("\n")) {
        if (line) errListeners.forEach((l) => l(line));
      }
      return { exitCode: result.exitCode ?? 0 };
    },
  };
}

describe("CodexBinaryService & Installer helpers", function () {
  it("builds macOS and Windows candidate binary paths and validates auth helpers", function () {
    const macPaths = getCodexDefaultCandidatePaths("macos", "/Users/alice");
    assert.equal(macPaths[0], "/opt/homebrew/bin/codex");
    assert.include(macPaths, "/Users/alice/.local/bin/codex");

    const winPaths = getCodexDefaultCandidatePaths(
      "windows",
      "C:\\Users\\alice",
      "C:\\Users\\alice\\AppData\\Local",
      "C:\\Users\\alice\\AppData\\Roaming",
    );
    assert.include(winPaths, "C:\\Users\\alice\\.local\\bin\\codex.exe");
    assert.include(
      winPaths,
      "C:\\Users\\alice\\AppData\\Roaming\\npm\\codex.cmd",
    );

    assert.isTrue(isCodexLoggedInStatus("Logged in using ChatGPT", 0));
    assert.isFalse(isCodexLoggedInStatus("Not logged in", 0));
    assert.isFalse(isCodexLoggedInStatus("Logged in", 1));
    assert.isTrue(isCodexAuthRequiredError("Please run codex login"));
    assert.isFalse(isCodexAuthRequiredError("timeout"));

    assert.include(getCodexOfficialInstallCommand(), "@openai/codex");
    assert.equal(
      extractCodexAuthUrlFromLine(
        "Visit https://auth.openai.com/authorize?x=1",
      ),
      "https://auth.openai.com/authorize?x=1",
    );
    assert.isNull(
      extractCodexAuthUrlFromLine("Visit https://evil.example.com"),
    );
  });

  it("reports not_installed, need_login, and ready snapshots", async function () {
    const missing = await detectCodexEnvironment({
      platform: "macos",
      homeDir: "/Users/alice",
      fileExists: async () => false,
      spawner: async () => createFakeProcess({ exitCode: 1 }),
    });
    assert.equal(missing.status, "not_installed");

    const needLogin = await detectCodexEnvironment({
      platform: "macos",
      homeDir: "/Users/alice",
      fileExists: async (p) => p === "/opt/homebrew/bin/codex",
      spawner: async (opts) => {
        if (opts.arguments.includes("--version")) {
          return createFakeProcess({
            stdout: "codex-cli 0.172.0\n",
            exitCode: 0,
          });
        }
        return createFakeProcess({ stdout: "Not logged in\n", exitCode: 1 });
      },
    });
    assert.equal(needLogin.status, "need_login");
    assert.equal(needLogin.version, "0.172.0");

    const ready = await detectCodexEnvironment({
      platform: "macos",
      homeDir: "/Users/alice",
      fileExists: async (p) => p === "/opt/homebrew/bin/codex",
      spawner: async (opts) => {
        if (opts.arguments.includes("--version")) {
          return createFakeProcess({
            stdout: "codex-cli 0.172.0\n",
            exitCode: 0,
          });
        }
        return createFakeProcess({
          stdout: "Logged in using ChatGPT\n",
          exitCode: 0,
        });
      },
      probeCatalog: async () => ({
        models: [{ modelId: "gpt-6.2-sol", name: "GPT-6.2-Sol" }],
        defaultModelId: "gpt-6.2-sol",
        tierName: "ChatGPT Plus",
        requiresAuth: false,
      }),
    });
    assert.equal(ready.status, "ready");
    assert.equal(ready.version, "0.172.0");
    assert.equal(ready.tierName, "ChatGPT Plus");
    assert.equal(ready.activeModelId, "gpt-6.2-sol");
  });

  it("fast-verifies fresh cached Codex snapshot without launching app-server", async function () {
    const cached: AntigravityEnvironmentSnapshot = {
      status: "ready",
      binaryPath: "/opt/homebrew/bin/codex",
      version: "0.172.0",
      models: [
        {
          modelId: "gpt-6.2-sol",
          name: "GPT-6.2-Sol",
          supportedReasoningEfforts: ["low", "medium", "high"],
        },
      ],
      activeModelId: "gpt-6.2-sol",
      tierName: "ChatGPT Plus",
      checkedAt: Date.now(),
    };
    const spawned: string[][] = [];
    const spawner: ProcessSpawner = async (opts) => {
      spawned.push(opts.arguments);
      if (opts.arguments.includes("--version")) {
        return createFakeProcess({
          stdout: "codex-cli 0.172.0\n",
          exitCode: 0,
        });
      }
      return createFakeProcess({
        stdout: "Logged in using ChatGPT\n",
        exitCode: 0,
      });
    };

    const verified = await fastVerifyCodexEnvironment(cached, {
      platform: "macos",
      fileExists: async (p) => p === "/opt/homebrew/bin/codex",
      spawner,
    });
    assert.equal(verified.snapshot.status, "ready");
    assert.isFalse(verified.needsBackgroundRefresh);
    assert.deepEqual(spawned, [["--version"], ["login", "status"]]);

    // When logged out externally, fast verify immediately reports need_login
    const loggedOut = await fastVerifyCodexEnvironment(cached, {
      platform: "macos",
      fileExists: async (p) => p === "/opt/homebrew/bin/codex",
      spawner: async (opts) => {
        if (opts.arguments.includes("--version")) {
          return createFakeProcess({
            stdout: "codex-cli 0.172.0\n",
            exitCode: 0,
          });
        }
        return createFakeProcess({ stdout: "Not logged in\n", exitCode: 1 });
      },
    });
    assert.equal(loggedOut.snapshot.status, "need_login");
  });
});

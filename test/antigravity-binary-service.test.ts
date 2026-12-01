import { assert } from "chai";
import {
  detectAntigravityEnvironment,
  getDefaultCandidatePaths,
  isAuthRequiredError,
  parseModelsOutput,
  parseVersionOutput,
} from "../src/modules/antigravity/AntigravityBinaryService.ts";
import {
  extractAuthUrlFromLine,
  getOfficialInstallCommand,
} from "../src/modules/antigravity/AntigravityInstaller.ts";
import {
  mergeNoProxyList,
  parseMacOsScutilProxy,
  runProcessCapture,
} from "../src/modules/antigravity/AntigravitySubprocess.ts";
import type {
  ProcessSpawner,
  SpawnProcessOptions,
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

describe("AntigravityBinaryService & Installer helpers", function () {
  it("builds macOS and Windows candidate binary paths", function () {
    const macPaths = getDefaultCandidatePaths("macos", "/Users/alice");
    assert.equal(macPaths[0], "/Users/alice/.local/bin/agy");
    assert.include(macPaths, "/opt/homebrew/bin/agy");

    const winPaths = getDefaultCandidatePaths(
      "windows",
      "C:\\Users\\alice",
      "C:\\Users\\alice\\AppData\\Local",
    );
    assert.equal(winPaths[0], "C:\\Users\\alice\\.local\\bin\\agy.exe");
    assert.include(
      winPaths,
      "C:\\Users\\alice\\AppData\\Local\\Programs\\antigravity\\agy.exe",
    );
  });

  it("parses version and models output accurately", function () {
    assert.equal(parseVersionOutput("1.5.18\n"), "1.5.18");
    assert.equal(parseVersionOutput("agy v1.6.0-beta.1"), "1.6.0-beta.1");
    assert.isNull(parseVersionOutput("   "));

    const models = parseModelsOutput(
      [
        "Fetching available models...",
        "gemini-4-neon-high\tGemini 4 Neon (High)",
        "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
        "gemini-4-neon-high\tGemini 4 Neon (High)",
      ].join("\n"),
    );
    assert.deepEqual(models, [
      { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
    ]);
  });

  it("detects authentication-required errors and official auth/install URLs", function () {
    assert.isTrue(isAuthRequiredError("Error: authentication required"));
    assert.isTrue(isAuthRequiredError("Please sign in first"));
    assert.isFalse(isAuthRequiredError("network timeout"));

    assert.include(
      getOfficialInstallCommand("macos"),
      "https://antigravity.google/cli/install.sh",
    );
    assert.include(
      getOfficialInstallCommand("windows"),
      "https://antigravity.google/cli/install.ps1",
    );

    assert.equal(
      extractAuthUrlFromLine(
        "Open https://accounts.google.com/o/oauth2/v2/auth?client=1 to sign in.",
      ),
      "https://accounts.google.com/o/oauth2/v2/auth?client=1",
    );
    assert.isNull(extractAuthUrlFromLine("Open https://example.com/phish"));
  });

  it("reports not_installed, need_login, and ready environment snapshots", async function () {
    const missing = await detectAntigravityEnvironment({
      platform: "macos",
      homeDir: "/Users/alice",
      fileExists: async () => false,
      spawner: async () => createFakeProcess({ exitCode: 1 }),
    });
    assert.equal(missing.status, "not_installed");
    assert.isNull(missing.binaryPath);

    const needLoginSpawner: ProcessSpawner = async (
      opts: SpawnProcessOptions,
    ) => {
      if (opts.arguments.includes("--version")) {
        return createFakeProcess({ stdout: "1.5.18\n", exitCode: 0 });
      }
      return createFakeProcess({
        stderr: "Error: authentication required. Run agy acp --login",
        exitCode: 1,
      });
    };
    const needLogin = await detectAntigravityEnvironment({
      platform: "macos",
      homeDir: "/Users/alice",
      fileExists: async (p) => p === "/Users/alice/.local/bin/agy",
      spawner: needLoginSpawner,
    });
    assert.equal(needLogin.status, "need_login");
    assert.equal(needLogin.version, "1.5.18");

    const readySpawner: ProcessSpawner = async (opts: SpawnProcessOptions) => {
      if (opts.arguments.includes("--version")) {
        return createFakeProcess({ stdout: "1.5.18\n", exitCode: 0 });
      }
      return createFakeProcess({
        stdout: "gemini-4-neon-high\tGemini 4 Neon (High)\n",
        exitCode: 0,
      });
    };
    const ready = await detectAntigravityEnvironment({
      platform: "macos",
      homeDir: "/Users/alice",
      fileExists: async (p) => p === "/Users/alice/.local/bin/agy",
      spawner: readySpawner,
    });
    assert.equal(ready.status, "ready");
    assert.equal(ready.models.length, 1);
    assert.equal(ready.activeModelId, "gemini-4-neon-high");
  });

  it("parses macOS scutil --proxy output and preserves localhost in NO_PROXY", function () {
    const env = parseMacOsScutilProxy(`
<dictionary> {
  ExceptionsList : <array> {
    0 : localhost
    1 : *.local
    2 : 10.0.0.0/8
  }
  HTTPEnable : 1
  HTTPPort : 1082
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 1082
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 0
}
`);
    assert.equal(env.HTTP_PROXY, "http://127.0.0.1:1082");
    assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:1082");
    assert.include(env.NO_PROXY, "127.0.0.1");
    assert.include(env.NO_PROXY, "localhost");
    assert.include(env.NO_PROXY, "*.local");
    assert.include(mergeNoProxyList("example.com"), "127.0.0.1");
  });

  it("appends timeout reason even when stderr already emitted progress text", async function () {
    const slowSpawner: ProcessSpawner = async () => {
      const errListeners: Array<(line: string) => void> = [];
      let resolveWait!: (value: { exitCode: number }) => void;
      const waitPromise = new Promise<{ exitCode: number }>((resolve) => {
        resolveWait = resolve;
      });
      return {
        writeStdin: async () => undefined,
        closeStdin: async () => undefined,
        onStdoutLine: () => undefined,
        onStderrLine: (l) => errListeners.push(l),
        kill: async () => {
          resolveWait({ exitCode: -15 });
        },
        wait: async () => {
          errListeners.forEach((l) => l("Fetching available models..."));
          return waitPromise;
        },
      };
    };

    const res = await runProcessCapture(
      {
        command: "/usr/local/bin/agy",
        arguments: ["models"],
        timeoutMs: 30,
      },
      slowSpawner,
    );
    assert.notEqual(res.exitCode, 0);
    assert.include(res.stderr, "Fetching available models...");
    assert.include(res.stderr, "timed out");
  });
});

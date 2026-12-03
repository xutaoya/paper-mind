import { assert } from "chai";
import {
  detectAntigravityEnvironment,
  fastVerifyAntigravityEnvironment,
  findAntigravityBinary,
  getDefaultCandidatePaths,
  isAuthRequiredError,
  parseModelsOutput,
  parseVersionOutput,
  selectBestWindowsExecutable,
} from "../src/modules/antigravity/AntigravityBinaryService.ts";
import {
  extractAuthUrlFromLine,
  getOfficialInstallCommand,
} from "../src/modules/antigravity/AntigravityInstaller.ts";
import {
  mergeNoProxyList,
  parseMacOsScutilProxy,
  parseWindowsRegProxy,
  resolveWindowsSpawnCommand,
  runProcessCapture,
} from "../src/modules/antigravity/AntigravitySubprocess.ts";
import type {
  AntigravityEnvironmentSnapshot,
  ProcessSpawner,
  SpawnProcessOptions,
  SpawnedProcess,
} from "../src/modules/antigravity/AntigravityTypes.ts";

const cachedPath = "/custom/ag/agy";

function cachedEnvironment(): AntigravityEnvironmentSnapshot {
  return {
    status: "ready",
    binaryPath: cachedPath,
    version: "1.5.18",
    models: [{ modelId: "gemini", name: "Gemini" }],
    activeModelId: "gemini",
    tierName: "Google AI Pro",
    checkedAt: Date.now(),
  };
}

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

  it("verifies a fresh cached snapshot with one existence check and only --version", async function () {
    const cached = cachedEnvironment();
    const paths: string[] = [];
    const commands: string[][] = [];
    const result = await fastVerifyAntigravityEnvironment(cached, {
      fileExists: async (path) => {
        paths.push(path);
        return path === cachedPath;
      },
      spawner: async ({ arguments: args }) => {
        commands.push(args);
        return createFakeProcess({ stdout: "agy 1.5.18" });
      },
    });
    assert.deepEqual(paths, [cachedPath]);
    assert.deepEqual(commands, [["--version"]]);
    assert.deepEqual(result, {
      snapshot: cached,
      needsBackgroundRefresh: false,
    });
  });

  async function verifyCachedVersion(
    cached: AntigravityEnvironmentSnapshot,
    version: string,
  ) {
    return fastVerifyAntigravityEnvironment(cached, {
      fileExists: async (path) => path === cachedPath,
      spawner: async ({ arguments: args }) => {
        assert.deepEqual(args, ["--version"]);
        return createFakeProcess({ stdout: version });
      },
    });
  }

  it("returns cached models immediately and asks for revalidation when the version changes", async function () {
    const cached = cachedEnvironment();
    const result = await verifyCachedVersion(cached, "1.6.0");
    assert.isTrue(result.needsBackgroundRefresh);
    assert.deepEqual(result.snapshot, { ...cached, version: "1.6.0" });
  });

  it("returns cached models immediately and asks for revalidation after 24 hours", async function () {
    const cached = cachedEnvironment();
    cached.checkedAt -= 24 * 60 * 60 * 1000 + 1;
    const result = await verifyCachedVersion(cached, "1.5.18");
    assert.isTrue(result.needsBackgroundRefresh);
    assert.deepEqual(result.snapshot, cached);
  });

  it("reports a disappeared executable without spawning a process", async function () {
    let spawns = 0;
    const result = await fastVerifyAntigravityEnvironment(cachedEnvironment(), {
      fileExists: async () => false,
      spawner: async () => {
        spawns++;
        return createFakeProcess({ exitCode: 1 });
      },
    });
    assert.equal(spawns, 0);
    assert.equal(result.snapshot.status, "not_installed");
    assert.isNull(result.snapshot.binaryPath);
    assert.isFalse(result.needsBackgroundRefresh);
  });

  it("requests a full probe when a different custom executable is configured", async function () {
    const cached = cachedEnvironment();
    const customBinaryPath = "/new/agy";
    let spawns = 0;
    const result = await fastVerifyAntigravityEnvironment(cached, {
      customBinaryPath,
      fileExists: async () => true,
      spawner: async () => {
        spawns++;
        return createFakeProcess({});
      },
    });
    assert.equal(spawns, 0);
    assert.isTrue(result.needsBackgroundRefresh);
    assert.deepEqual(result.snapshot, {
      ...cached,
      binaryPath: customBinaryPath,
      status: "checking",
    });
  });

  it("reports a failed version check without treating stderr as a version", async function () {
    const result = await fastVerifyAntigravityEnvironment(cachedEnvironment(), {
      fileExists: async (path) => path === cachedPath,
      spawner: async () =>
        createFakeProcess({ stderr: "Permission denied", exitCode: 1 }),
    });
    assert.equal(result.snapshot.status, "error");
    assert.equal(result.snapshot.errorMessage, "Permission denied");
    assert.isFalse(result.needsBackgroundRefresh);
  });

  it("starts both full probes before emitting version and path while models are pending", async function () {
    const commands: string[][] = [];
    const modelsProcess = createFakeProcess({ stdout: "gemini\tGemini" });
    let finishModels!: () => void;
    const pendingModels = new Promise<void>((resolve) => {
      finishModels = resolve;
    });
    let reportPartial!: (value: AntigravityEnvironmentSnapshot) => void;
    const partialSnapshot = new Promise<AntigravityEnvironmentSnapshot>(
      (resolve) => {
        reportPartial = resolve;
      },
    );
    const detection = detectAntigravityEnvironment({
      customBinaryPath: cachedPath,
      fileExists: async (path) => path === cachedPath,
      spawner: async ({ arguments: args }) => {
        commands.push(args);
        if (args[0] === "--version") {
          return createFakeProcess({ stdout: "1.5.18" });
        }
        return {
          ...modelsProcess,
          wait: async () => {
            await pendingModels;
            return modelsProcess.wait();
          },
        };
      },
      onPartialSnapshot: reportPartial,
    });
    try {
      const partial = await Promise.race([partialSnapshot, detection]);
      assert.deepEqual(commands, [["--version"], ["models"]]);
      assert.include(partial, {
        status: "checking",
        binaryPath: cachedPath,
        version: "1.5.18",
      });
    } finally {
      finishModels();
    }
    const ready = await detection;
    assert.equal(ready.status, "ready");
    assert.deepEqual(ready.models, [{ modelId: "gemini", name: "Gemini" }]);
  });

  it("uses the models result to distinguish auth, errors and success when version probing fails", async function () {
    const deps = {
      customBinaryPath: cachedPath,
      fileExists: async (path: string) => path === cachedPath,
    };
    const probe = (modelsResult: Parameters<typeof createFakeProcess>[0]) =>
      detectAntigravityEnvironment({
        ...deps,
        spawner: async ({ arguments: args }) =>
          createFakeProcess(
            args[0] === "--version"
              ? { stderr: "Version unavailable", exitCode: 1 }
              : modelsResult,
          ),
      });

    assert.equal(
      (await probe({ stdout: "Unauthenticated" })).status,
      "need_login",
    );
    assert.include(
      await probe({ stderr: "Network unavailable", exitCode: 1 }),
      {
        status: "error",
        binaryPath: cachedPath,
        errorMessage: "Version unavailable",
      },
    );
    const ready = await probe({ stdout: "gemini\tGemini" });
    assert.equal(ready.status, "ready");
    assert.isNull(ready.version);
    assert.deepEqual(ready.models, [{ modelId: "gemini", name: "Gemini" }]);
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

  it("prefers .exe over .cmd and extensionless shims on Windows and wraps .cmd via cmd.exe", async function () {
    const winPaths = getDefaultCandidatePaths(
      "windows",
      "C:\\Users\\alice",
      "C:\\Users\\alice\\AppData\\Local",
    );
    assert.include(
      winPaths,
      "C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.exe",
    );
    assert.include(
      winPaths,
      "C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.cmd",
    );

    assert.equal(
      selectBestWindowsExecutable([
        "C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy",
        "C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.cmd",
        "C:\\Users\\alice\\.local\\bin\\agy.exe",
      ]),
      "C:\\Users\\alice\\.local\\bin\\agy.exe",
    );
    assert.equal(
      selectBestWindowsExecutable([
        "C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy",
        "C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.cmd",
      ]),
      "C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.cmd",
    );

    const foundViaWhere = await findAntigravityBinary({
      platform: "windows",
      homeDir: "C:\\Users\\alice",
      localAppData: "C:\\Users\\alice\\AppData\\Local",
      fileExists: async () => false,
      spawner: async (opts) => {
        assert.include(opts.command.toLowerCase(), "where.exe");
        return createFakeProcess({
          stdout: [
            "C:\\Tools\\Antigravity\\bin\\agy",
            "C:\\Tools\\Antigravity\\bin\\agy.cmd",
            "C:\\Tools\\Antigravity\\bin\\agy.exe",
          ].join("\r\n"),
          exitCode: 0,
        });
      },
    });
    assert.equal(foundViaWhere, "C:\\Tools\\Antigravity\\bin\\agy.exe");

    assert.deepEqual(
      resolveWindowsSpawnCommand("powershell.exe", ["-NoProfile"], "D:\\WIN"),
      {
        command: "D:\\WIN\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        arguments: ["-NoProfile"],
      },
    );
    assert.deepEqual(
      resolveWindowsSpawnCommand(
        "C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.cmd",
        ["acp", "--sandbox"],
        "C:\\Windows",
      ),
      {
        command: "C:\\Windows\\System32\\cmd.exe",
        arguments: [
          "/d",
          "/c",
          "C:\\Users\\alice\\AppData\\Local\\Programs\\Antigravity\\bin\\agy.cmd",
          "acp",
          "--sandbox",
        ],
      },
    );
    assert.deepEqual(
      resolveWindowsSpawnCommand(
        "C:\\Users\\alice\\.local\\bin\\agy.exe",
        ["--version"],
        "C:\\Windows",
      ),
      {
        command: "C:\\Users\\alice\\.local\\bin\\agy.exe",
        arguments: ["--version"],
      },
    );
  });

  it("parses Windows registry proxy settings and preserves localhost in NO_PROXY", function () {
    const disabled = parseWindowsRegProxy(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    127.0.0.1:7890
`);
    assert.deepEqual(disabled, {});

    const single = parseWindowsRegProxy(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    localhost;127.*;*.corp.local;<local>
`);
    assert.equal(single.HTTP_PROXY, "http://127.0.0.1:7890");
    assert.equal(single.HTTPS_PROXY, "http://127.0.0.1:7890");
    assert.include(single.NO_PROXY, "127.0.0.1");
    assert.include(single.NO_PROXY, "*.corp.local");
    assert.notInclude(single.NO_PROXY, "<local>");

    const multi = parseWindowsRegProxy(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892
`);
    assert.equal(multi.HTTP_PROXY, "http://127.0.0.1:7890");
    assert.equal(multi.HTTPS_PROXY, "http://127.0.0.1:7891");
    assert.equal(multi.ALL_PROXY, "socks5://127.0.0.1:7892");
    assert.include(multi.NO_PROXY, "127.0.0.1");
  });
});

import type {
  AntigravityPlatform,
  ProcessSpawner,
  SpawnProcessOptions,
  SpawnedProcess,
} from "./AntigravityTypes";

interface GeckoSubprocessPipe {
  readString(count?: number): Promise<string>;
  write(data: string): Promise<void>;
  close(force?: boolean): Promise<void>;
}

interface GeckoSubprocessHandle {
  stdin?: GeckoSubprocessPipe;
  stdout?: GeckoSubprocessPipe;
  stderr?: GeckoSubprocessPipe;
  wait(): Promise<{ exitCode: number }>;
  kill(timeout?: number): Promise<void>;
}

interface GeckoSubprocessModule {
  call(options: {
    command: string;
    arguments?: string[];
    workdir?: string;
    environment?: Record<string, string>;
    environmentAppend?: boolean;
    stderr?: "pipe" | "stdout" | "inherit";
  }): Promise<GeckoSubprocessHandle>;
}

export interface SpawnProcessInternalOptions extends SpawnProcessOptions {
  skipProxyProbe?: boolean;
}

const MACOS_DEFAULT_PATH_SEGMENTS = [
  "/opt/homebrew/bin",
  "/opt/homebrew/sbin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
];

const LOCALHOST_NO_PROXY_ENTRIES = ["127.0.0.1", "localhost", "::1"];

let cachedSubprocessModule: GeckoSubprocessModule | null | undefined;
let cachedMacOsProxyEnv: {
  env: Record<string, string>;
  fetchedAt: number;
} | null = null;
let cachedWindowsProxyEnv: {
  env: Record<string, string>;
  fetchedAt: number;
} | null = null;
const SYSTEM_PROXY_CACHE_TTL_MS = 30_000;

export function getWindowsSystemRoot(
  readEnv: (name: string) => string = getEnvVar,
): string {
  const root = (readEnv("SystemRoot") || readEnv("WINDIR") || "C:\\Windows")
    .trim()
    .replace(/[\\/]+$/, "");
  return root || "C:\\Windows";
}

export function getWindowsSystemBinaryPath(
  relativePath: string,
  systemRoot: string = getWindowsSystemRoot(),
): string {
  const cleanRoot = systemRoot.replace(/[\\/]+$/, "") || "C:\\Windows";
  const cleanRel = relativePath.replace(/^[\\/]+/, "");
  return `${cleanRoot}\\${cleanRel}`;
}

export function resolveWindowsSpawnCommand(
  command: string,
  args: string[],
  systemRoot: string = getWindowsSystemRoot(),
): { command: string; arguments: string[] } {
  const trimmed = command.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "powershell.exe" || lower === "powershell") {
    return {
      command: getWindowsSystemBinaryPath(
        "System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        systemRoot,
      ),
      arguments: args,
    };
  }
  if (lower === "where.exe" || lower === "where") {
    return {
      command: getWindowsSystemBinaryPath("System32\\where.exe", systemRoot),
      arguments: args,
    };
  }
  if (lower === "cmd.exe" || lower === "cmd") {
    return {
      command: getWindowsSystemBinaryPath("System32\\cmd.exe", systemRoot),
      arguments: args,
    };
  }
  if (lower === "reg.exe" || lower === "reg") {
    return {
      command: getWindowsSystemBinaryPath("System32\\reg.exe", systemRoot),
      arguments: args,
    };
  }
  if (/\.(?:cmd|bat)$/i.test(trimmed)) {
    return {
      command: getWindowsSystemBinaryPath("System32\\cmd.exe", systemRoot),
      arguments: ["/d", "/c", trimmed, ...args],
    };
  }
  return { command: trimmed, arguments: args };
}

export function mergeNoProxyList(
  existing: string,
  extra: readonly string[] = [],
): string {
  const seen = new Set<string>();
  const items: string[] = [];
  const add = (entry: string): void => {
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    items.push(trimmed);
  };
  for (const entry of LOCALHOST_NO_PROXY_ENTRIES) add(entry);
  for (const entry of existing.split(",")) add(entry);
  for (const entry of extra) add(entry);
  return items.join(",");
}

export function parseMacOsScutilProxy(output: string): Record<string, string> {
  const scalar = (key: string): string => {
    const match = output.match(new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, "m"));
    return match ? match[1].trim() : "";
  };

  const env: Record<string, string> = {};
  const httpEnable = scalar("HTTPEnable") === "1";
  const httpHost = scalar("HTTPProxy");
  const httpPort = scalar("HTTPPort");
  if (httpEnable && httpHost && httpPort) {
    const url = `http://${httpHost}:${httpPort}`;
    env.HTTP_PROXY = url;
    env.http_proxy = url;
  }

  const httpsEnable = scalar("HTTPSEnable") === "1";
  const httpsHost = scalar("HTTPSProxy");
  const httpsPort = scalar("HTTPSPort");
  if (httpsEnable && httpsHost && httpsPort) {
    const url = `http://${httpsHost}:${httpsPort}`;
    env.HTTPS_PROXY = url;
    env.https_proxy = url;
  }

  const socksEnable = scalar("SOCKSEnable") === "1";
  const socksHost = scalar("SOCKSProxy");
  const socksPort = scalar("SOCKSPort");
  if (socksEnable && socksHost && socksPort) {
    const url = `socks5://${socksHost}:${socksPort}`;
    env.ALL_PROXY = url;
    env.all_proxy = url;
    if (!env.HTTPS_PROXY) {
      env.HTTPS_PROXY = url;
      env.https_proxy = url;
    }
    if (!env.HTTP_PROXY) {
      env.HTTP_PROXY = url;
      env.http_proxy = url;
    }
  }

  const exceptions: string[] = [];
  const listMatch = output.match(
    /ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/,
  );
  if (listMatch) {
    for (const line of listMatch[1].split(/\r?\n/)) {
      const itemMatch = line.match(/^\s*\d+\s*:\s*(.+)$/);
      if (itemMatch) {
        const val = itemMatch[1].trim();
        if (val) exceptions.push(val);
      }
    }
  }

  if (Object.keys(env).length > 0) {
    const noProxy = mergeNoProxyList("", exceptions);
    env.NO_PROXY = noProxy;
    env.no_proxy = noProxy;
  }

  return env;
}

async function resolveMacOsSystemProxyEnv(): Promise<Record<string, string>> {
  const existingProxy =
    getEnvVar("HTTPS_PROXY") ||
    getEnvVar("https_proxy") ||
    getEnvVar("HTTP_PROXY") ||
    getEnvVar("http_proxy") ||
    getEnvVar("ALL_PROXY") ||
    getEnvVar("all_proxy");
  if (existingProxy) {
    const noProxy = mergeNoProxyList(
      getEnvVar("NO_PROXY") || getEnvVar("no_proxy"),
    );
    return { NO_PROXY: noProxy, no_proxy: noProxy };
  }

  const now = Date.now();
  if (
    cachedMacOsProxyEnv &&
    now - cachedMacOsProxyEnv.fetchedAt < SYSTEM_PROXY_CACHE_TTL_MS
  ) {
    return cachedMacOsProxyEnv.env;
  }

  try {
    const res = await runProcessCapture(
      {
        command: "/usr/sbin/scutil",
        arguments: ["--proxy"],
        timeoutMs: 3000,
        skipProxyProbe: true,
      },
      defaultProcessSpawner,
    );
    const parsed = res.exitCode === 0 ? parseMacOsScutilProxy(res.stdout) : {};
    const noProxy = mergeNoProxyList(parsed.NO_PROXY || "");
    const env = { ...parsed, NO_PROXY: noProxy, no_proxy: noProxy };
    cachedMacOsProxyEnv = { env, fetchedAt: now };
    return env;
  } catch {
    const noProxy = mergeNoProxyList("");
    return { NO_PROXY: noProxy, no_proxy: noProxy };
  }
}

function normalizeProxyUrl(
  rawValue: string,
  defaultScheme: "http" | "socks5" = "http",
): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `${defaultScheme}://${trimmed}`;
}

export function parseWindowsRegProxy(output: string): Record<string, string> {
  const readRegValue = (name: string): string => {
    const match = output.match(
      new RegExp(`^\\s*${name}\\s+REG_[A-Z_]+\\s+(.+)$`, "im"),
    );
    return match ? match[1].trim() : "";
  };

  const proxyEnableRaw = readRegValue("ProxyEnable").toLowerCase();
  const proxyEnabled =
    proxyEnableRaw === "0x1" ||
    proxyEnableRaw === "1" ||
    parseInt(proxyEnableRaw, 16) === 1;
  if (!proxyEnabled) {
    return {};
  }

  const proxyServer = readRegValue("ProxyServer");
  if (!proxyServer) {
    return {};
  }

  const env: Record<string, string> = {};
  if (proxyServer.includes("=")) {
    for (const part of proxyServer.split(";")) {
      const eqIdx = part.indexOf("=");
      if (eqIdx <= 0) continue;
      const proto = part.slice(0, eqIdx).trim().toLowerCase();
      const target = part.slice(eqIdx + 1).trim();
      if (!target) continue;
      if (proto === "http") {
        const url = normalizeProxyUrl(target, "http");
        env.HTTP_PROXY = url;
        env.http_proxy = url;
      } else if (proto === "https") {
        const url = normalizeProxyUrl(target, "http");
        env.HTTPS_PROXY = url;
        env.https_proxy = url;
      } else if (
        proto === "socks" ||
        proto === "socks5" ||
        proto === "socks4"
      ) {
        const url = normalizeProxyUrl(target, "socks5");
        env.ALL_PROXY = url;
        env.all_proxy = url;
      }
    }
    if (env.ALL_PROXY) {
      if (!env.HTTPS_PROXY) {
        env.HTTPS_PROXY = env.ALL_PROXY;
        env.https_proxy = env.ALL_PROXY;
      }
      if (!env.HTTP_PROXY) {
        env.HTTP_PROXY = env.ALL_PROXY;
        env.http_proxy = env.ALL_PROXY;
      }
    }
  } else {
    const url = normalizeProxyUrl(proxyServer, "http");
    if (url) {
      env.HTTP_PROXY = url;
      env.http_proxy = url;
      env.HTTPS_PROXY = url;
      env.https_proxy = url;
      if (/^socks/i.test(url)) {
        env.ALL_PROXY = url;
        env.all_proxy = url;
      }
    }
  }

  if (Object.keys(env).length > 0) {
    const overrideRaw = readRegValue("ProxyOverride");
    const overrides = overrideRaw
      .split(";")
      .map((item) => item.trim())
      .filter((item) => Boolean(item) && item.toLowerCase() !== "<local>");
    const noProxy = mergeNoProxyList("", overrides);
    env.NO_PROXY = noProxy;
    env.no_proxy = noProxy;
  }

  return env;
}

async function resolveWindowsSystemProxyEnv(): Promise<Record<string, string>> {
  const existingProxy =
    getEnvVar("HTTPS_PROXY") ||
    getEnvVar("https_proxy") ||
    getEnvVar("HTTP_PROXY") ||
    getEnvVar("http_proxy") ||
    getEnvVar("ALL_PROXY") ||
    getEnvVar("all_proxy");
  if (existingProxy) {
    const noProxy = mergeNoProxyList(
      getEnvVar("NO_PROXY") || getEnvVar("no_proxy"),
    );
    return { NO_PROXY: noProxy, no_proxy: noProxy };
  }

  const now = Date.now();
  if (
    cachedWindowsProxyEnv &&
    now - cachedWindowsProxyEnv.fetchedAt < SYSTEM_PROXY_CACHE_TTL_MS
  ) {
    return cachedWindowsProxyEnv.env;
  }

  try {
    const res = await runProcessCapture(
      {
        command: getWindowsSystemBinaryPath("System32\\reg.exe"),
        arguments: [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
        ],
        timeoutMs: 3000,
        skipProxyProbe: true,
      },
      defaultProcessSpawner,
    );
    const parsed = res.exitCode === 0 ? parseWindowsRegProxy(res.stdout) : {};
    const noProxy = mergeNoProxyList(parsed.NO_PROXY || "");
    const env = { ...parsed, NO_PROXY: noProxy, no_proxy: noProxy };
    cachedWindowsProxyEnv = { env, fetchedAt: now };
    return env;
  } catch {
    const noProxy = mergeNoProxyList("");
    return { NO_PROXY: noProxy, no_proxy: noProxy };
  }
}

export function detectHostPlatform(): AntigravityPlatform {
  if (typeof Zotero !== "undefined") {
    if (Zotero.isMac) return "macos";
    if (Zotero.isWin) return "windows";
    return "linux";
  }
  const os = typeof process !== "undefined" ? process.platform : "darwin";
  if (os === "win32") return "windows";
  if (os === "darwin") return "macos";
  return "linux";
}

export function getUserHomeDirectory(): string {
  try {
    if (typeof Services !== "undefined" && typeof Ci !== "undefined") {
      const home = Services.dirsvc.get("Home", Ci.nsIFile);
      if (home?.path) return home.path;
    }
  } catch {
    // Fall back to process.env below.
  }
  if (typeof process !== "undefined") {
    return process.env.HOME || process.env.USERPROFILE || "";
  }
  return "";
}

export function getEnvVar(name: string): string {
  try {
    if (typeof Components !== "undefined" && typeof Ci !== "undefined") {
      const classes = Components.classes as unknown as Record<
        string,
        { getService(iface: unknown): { get(key: string): string } }
      >;
      const env = classes["@mozilla.org/process/environment;1"]?.getService(
        Ci.nsIEnvironment,
      );
      if (env) {
        return env.get(name) || "";
      }
    }
  } catch {
    // Fall back to process.env below.
  }
  if (typeof process !== "undefined") {
    return process.env[name] || "";
  }
  return "";
}

export function buildEnrichedPath(
  platform: AntigravityPlatform,
  homeDir: string,
  currentPath: string,
): string {
  const sep = platform === "windows" ? ";" : ":";
  const segments: string[] = [];
  const seen = new Set<string>();
  const add = (dir: string): void => {
    const trimmed = dir.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    segments.push(trimmed);
  };

  if (platform === "windows") {
    if (homeDir) {
      add(`${homeDir}\\.local\\bin`);
      add(`${homeDir}\\.antigravity\\bin`);
    }
    const localAppData = getEnvVar("LOCALAPPDATA");
    if (localAppData) {
      add(`${localAppData}\\Programs\\antigravity`);
      add(`${localAppData}\\antigravity\\bin`);
    }
  } else {
    if (homeDir) {
      add(`${homeDir}/.local/bin`);
      add(`${homeDir}/.antigravity/bin`);
    }
    for (const dir of MACOS_DEFAULT_PATH_SEGMENTS) {
      add(dir);
    }
  }

  for (const part of currentPath.split(sep)) {
    add(part);
  }
  return segments.join(sep);
}

function loadGeckoSubprocess(): GeckoSubprocessModule {
  if (cachedSubprocessModule !== undefined) {
    if (!cachedSubprocessModule) {
      throw new Error("Mozilla Subprocess.sys.mjs is unavailable.");
    }
    return cachedSubprocessModule;
  }

  const chromeUtils = (globalThis as Record<string, unknown>).ChromeUtils as
    | {
        importESModule?: (uri: string) => Record<string, unknown>;
        import?: (uri: string) => Record<string, unknown>;
      }
    | undefined;

  if (chromeUtils?.importESModule) {
    try {
      const mod = chromeUtils.importESModule(
        "resource://gre/modules/Subprocess.sys.mjs",
      );
      if (mod?.Subprocess) {
        cachedSubprocessModule = mod.Subprocess as GeckoSubprocessModule;
        return cachedSubprocessModule;
      }
    } catch {
      // Try legacy JSM fallback below.
    }
  }

  if (chromeUtils?.import) {
    try {
      const mod = chromeUtils.import("resource://gre/modules/Subprocess.jsm");
      if (mod?.Subprocess) {
        cachedSubprocessModule = mod.Subprocess as GeckoSubprocessModule;
        return cachedSubprocessModule;
      }
    } catch {
      // Fall through to error.
    }
  }

  cachedSubprocessModule = null;
  throw new Error(
    "Subprocess module is unavailable in this Zotero runtime environment.",
  );
}

function startPipeLineReader(
  pipe: GeckoSubprocessPipe | undefined,
  listeners: Array<(line: string) => void>,
): Promise<void> {
  if (!pipe) return Promise.resolve();
  return (async () => {
    let buffer = "";
    try {
      while (true) {
        const chunk = await pipe.readString();
        if (!chunk) break;
        const scanStart = buffer.length;
        buffer += chunk;
        let offset = 0;
        let newlineIndex = buffer.indexOf("\n", scanStart);
        while (newlineIndex !== -1) {
          const line = buffer.slice(offset, newlineIndex).replace(/\r$/, "");
          offset = newlineIndex + 1;
          for (const listener of listeners) {
            try {
              listener(line);
            } catch {
              // Listener errors must not stall stdout draining.
            }
          }
          newlineIndex = buffer.indexOf("\n", offset);
        }
        if (offset) buffer = buffer.slice(offset);
      }
      if (buffer.length > 0) {
        const trailing = buffer.replace(/\r$/, "");
        for (const listener of listeners) {
          try {
            listener(trailing);
          } catch {
            // Ignore listener errors.
          }
        }
      }
    } catch {
      // Pipe closed or process terminated.
    }
  })();
}

export const defaultProcessSpawner: ProcessSpawner = async (
  options: SpawnProcessInternalOptions,
): Promise<SpawnedProcess> => {
  const Subprocess = loadGeckoSubprocess();
  const platform = detectHostPlatform();
  const homeDir = getUserHomeDirectory();
  const currentPath =
    platform === "windows"
      ? getEnvVar("Path") || getEnvVar("PATH")
      : getEnvVar("PATH");
  const enrichedPath = buildEnrichedPath(platform, homeDir, currentPath);
  const proxyEnv =
    !options.skipProxyProbe && platform === "macos"
      ? await resolveMacOsSystemProxyEnv()
      : !options.skipProxyProbe && platform === "windows"
        ? await resolveWindowsSystemProxyEnv()
        : {
            NO_PROXY: mergeNoProxyList(
              getEnvVar("NO_PROXY") || getEnvVar("no_proxy"),
            ),
            no_proxy: mergeNoProxyList(
              getEnvVar("NO_PROXY") || getEnvVar("no_proxy"),
            ),
          };

  const env: Record<string, string> = {
    ...proxyEnv,
    PATH: enrichedPath,
    ...(homeDir && platform !== "windows" ? { HOME: homeDir } : {}),
    ...(options.environment || {}),
  };

  const resolvedSpawn =
    platform === "windows"
      ? resolveWindowsSpawnCommand(options.command, options.arguments)
      : { command: options.command, arguments: options.arguments };

  const proc = await Subprocess.call({
    command: resolvedSpawn.command,
    arguments: resolvedSpawn.arguments,
    workdir: options.workdir || (homeDir ? homeDir : undefined),
    environment: env,
    environmentAppend: true,
    stderr: options.stderr || "pipe",
  });

  const stdoutListeners: Array<(line: string) => void> = [];
  const stderrListeners: Array<(line: string) => void> = [];
  let drainStarted = false;
  let drainPromise: Promise<void> = Promise.resolve();

  const ensureDraining = (): void => {
    if (drainStarted) return;
    drainStarted = true;
    drainPromise = Promise.all([
      startPipeLineReader(proc.stdout, stdoutListeners),
      options.stderr === "stdout"
        ? Promise.resolve()
        : startPipeLineReader(proc.stderr, stderrListeners),
    ]).then(() => undefined);
  };

  // Defer reading by a microtask so callers can attach listeners immediately
  // after await spawnProcess(...).
  Promise.resolve().then(ensureDraining);

  return {
    async writeStdin(text: string): Promise<void> {
      if (!proc.stdin) {
        throw new Error("Subprocess stdin is closed.");
      }
      await proc.stdin.write(text);
    },
    async closeStdin(): Promise<void> {
      if (proc.stdin) {
        await proc.stdin.close();
      }
    },
    onStdoutLine(listener: (line: string) => void): void {
      stdoutListeners.push(listener);
    },
    onStderrLine(listener: (line: string) => void): void {
      stderrListeners.push(listener);
    },
    async kill(timeoutMs = 300): Promise<void> {
      try {
        await proc.kill(timeoutMs);
      } catch {
        // Ignore kill errors on already-exited processes.
      }
    },
    async wait(): Promise<{ exitCode: number }> {
      ensureDraining();
      const [result] = await Promise.all([proc.wait(), drainPromise]);
      return result;
    },
  };
};

export interface CaptureProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function runProcessCapture(
  options: SpawnProcessInternalOptions & {
    abortSignal?: AbortSignal;
    timeoutMs?: number;
    keepStdinOpen?: boolean;
    onLine?: (line: string, stream: "stdout" | "stderr") => void;
  },
  spawner: ProcessSpawner = defaultProcessSpawner,
): Promise<CaptureProcessResult> {
  const proc = await spawner(options);
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  proc.onStdoutLine((line) => {
    stdoutLines.push(line);
    options.onLine?.(line, "stdout");
  });
  proc.onStderrLine((line) => {
    stderrLines.push(line);
    options.onLine?.(line, "stderr");
  });

  if (!options.keepStdinOpen) {
    void proc.closeStdin().catch(() => undefined);
  }

  const onAbort = () => {
    void proc.kill(200);
  };
  if (options.abortSignal) {
    if (options.abortSignal.aborted) {
      await proc.kill(200);
    } else {
      options.abortSignal.addEventListener("abort", onAbort, { once: true });
    }
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  if (options.timeoutMs && options.timeoutMs > 0) {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      void proc.kill(200);
    }, options.timeoutMs);
  }

  try {
    const { exitCode } = await proc.wait();
    if (timedOut) {
      const timeoutNote = `Command timed out after ${Math.round((options.timeoutMs || 0) / 1000)}s`;
      const existingErr = stderrLines.join("\n").trim();
      return {
        exitCode: exitCode === 0 ? 124 : exitCode,
        stdout: stdoutLines.join("\n"),
        stderr: existingErr ? `${existingErr} (${timeoutNote})` : timeoutNote,
      };
    }
    return {
      exitCode,
      stdout: stdoutLines.join("\n"),
      stderr: stderrLines.join("\n"),
    };
  } finally {
    if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
    options.abortSignal?.removeEventListener("abort", onAbort);
  }
}

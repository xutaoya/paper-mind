import { getPref } from "../../utils/prefs";
import type {
  AntigravityEnvironmentSnapshot,
  AntigravityModelInfo,
  AntigravityPlatform,
  ProcessSpawner,
} from "../antigravity/AntigravityTypes";
import {
  defaultProcessSpawner,
  detectHostPlatform,
  getEnvVar,
  getUserHomeDirectory,
  getWindowsSystemBinaryPath,
  runProcessCapture,
} from "../antigravity/AntigravitySubprocess";
import {
  parseVersionOutput,
  selectBestWindowsExecutable,
} from "../antigravity/AntigravityBinaryService";
import {
  CodexAppServerClient,
  type CodexCatalogProbeResult,
} from "./CodexAppServerClient";

const MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export interface CodexProbeDependencies {
  platform?: AntigravityPlatform;
  homeDir?: string;
  localAppData?: string;
  appData?: string;
  customBinaryPath?: string;
  cachedBinaryPath?: string;
  fileExists?: (path: string) => Promise<boolean>;
  spawner?: ProcessSpawner;
  probeCatalog?: (binaryPath: string) => Promise<CodexCatalogProbeResult>;
  onPartialSnapshot?: (partial: AntigravityEnvironmentSnapshot) => void;
}

export function getCodexDefaultCandidatePaths(
  platform: AntigravityPlatform,
  homeDir: string,
  localAppData = "",
  appData = "",
): string[] {
  const candidates: string[] = [];
  if (platform === "windows") {
    if (homeDir) {
      candidates.push(`${homeDir}\\.local\\bin\\codex.exe`);
      candidates.push(`${homeDir}\\.codex\\bin\\codex.exe`);
    }
    if (localAppData) {
      candidates.push(`${localAppData}\\Programs\\Codex\\codex.exe`);
      candidates.push(`${localAppData}\\Programs\\codex\\codex.exe`);
    }
    if (appData) {
      candidates.push(`${appData}\\npm\\codex.cmd`);
    } else if (homeDir) {
      candidates.push(`${homeDir}\\AppData\\Roaming\\npm\\codex.cmd`);
    }
  } else {
    candidates.push("/opt/homebrew/bin/codex");
    candidates.push("/usr/local/bin/codex");
    if (homeDir) {
      candidates.push(`${homeDir}/.local/bin/codex`);
      candidates.push(`${homeDir}/.npm-global/bin/codex`);
      candidates.push(`${homeDir}/.volta/bin/codex`);
    }
    candidates.push("/usr/bin/codex");
  }
  return candidates;
}

export function isCodexLoggedInStatus(
  output: string,
  exitCode: number,
): boolean {
  if (exitCode !== 0) return false;
  if (/\bnot\s+logged\s+in\b/i.test(output)) return false;
  return /\blogged\s+in\b/i.test(output);
}

export function isCodexAuthRequiredError(output: string): boolean {
  return /(?:not\s+logged\s+in|auth(?:entication)?\s+required|unauthorized|invalid\s+api\s+key|please\s+log\s*in|codex\s+login|sign\s*in\s+required|401\b)/i.test(
    output,
  );
}

async function defaultFileExists(path: string): Promise<boolean> {
  if (!path) return false;
  try {
    if (
      typeof IOUtils !== "undefined" &&
      typeof IOUtils.exists === "function"
    ) {
      return await IOUtils.exists(path);
    }
  } catch {
    // Fall through.
  }
  return false;
}

export function getCodexCustomBinaryPath(): string {
  try {
    return String(getPref("codexBinaryPath") || "").trim();
  } catch {
    return "";
  }
}

function getPreferredCodexModelId(): string {
  try {
    return String(getPref("codexModel") || "").trim();
  } catch {
    return "";
  }
}

function resolveActiveModelId(
  models: AntigravityModelInfo[],
  preferredModelId: string,
  fallbackModelId = "",
): string {
  if (preferredModelId && models.some((m) => m.modelId === preferredModelId)) {
    return preferredModelId;
  }
  if (fallbackModelId && models.some((m) => m.modelId === fallbackModelId)) {
    return fallbackModelId;
  }
  return models[0]?.modelId || preferredModelId || fallbackModelId;
}

export async function findCodexBinary(
  deps: CodexProbeDependencies = {},
  useShellLookup = true,
): Promise<string | null> {
  const fileExists = deps.fileExists ?? defaultFileExists;
  const customPath = (
    deps.customBinaryPath ?? getCodexCustomBinaryPath()
  ).trim();
  const checked = new Set<string>();
  const exists = (path: string): Promise<boolean> => {
    if (!path || checked.has(path)) return Promise.resolve(false);
    checked.add(path);
    return fileExists(path);
  };

  for (const path of [customPath, deps.cachedBinaryPath || ""]) {
    if (await exists(path)) return path;
  }

  const platform = deps.platform ?? detectHostPlatform();
  const homeDir = deps.homeDir ?? getUserHomeDirectory();
  const localAppData = deps.localAppData ?? getEnvVar("LOCALAPPDATA");
  const appData = deps.appData ?? getEnvVar("APPDATA");

  for (const candidate of getCodexDefaultCandidatePaths(
    platform,
    homeDir,
    localAppData,
    appData,
  )) {
    if (await exists(candidate)) return candidate;
  }

  if (!useShellLookup) {
    const windows = platform === "windows";
    const inheritedPath = windows
      ? getEnvVar("Path") || getEnvVar("PATH")
      : getEnvVar("PATH");
    let cmdFallback: string | null = null;
    for (const entry of inheritedPath.split(windows ? ";" : ":")) {
      const dir = entry
        .trim()
        .replace(/^"|"$/g, "")
        .replace(/[\\/]$/, "");
      if (!dir) continue;
      const candidate = windows ? `${dir}\\codex.exe` : `${dir}/codex`;
      if (await exists(candidate)) return candidate;
      if (windows && !cmdFallback) {
        const cmdCandidate = `${dir}\\codex.cmd`;
        if (await exists(cmdCandidate)) {
          cmdFallback = cmdCandidate;
        }
      }
    }
    return cmdFallback;
  }

  const spawner = deps.spawner ?? defaultProcessSpawner;
  try {
    const result =
      platform === "windows"
        ? await runProcessCapture(
            {
              command: getWindowsSystemBinaryPath("System32\\where.exe"),
              arguments: ["codex"],
              timeoutMs: 4000,
            },
            spawner,
          )
        : await runProcessCapture(
            {
              command: "/bin/bash",
              arguments: ["-lc", "command -v codex"],
              timeoutMs: 4000,
            },
            spawner,
          );
    if (result.exitCode === 0) {
      const lines = result.stdout.trim().split(/\r?\n/);
      const found =
        platform === "windows"
          ? selectBestWindowsExecutable(lines)
          : lines[0]?.trim() || null;
      if (found) return found;
    }
  } catch {
    // Ignore shell lookup errors.
  }

  return null;
}

async function defaultProbeCatalog(
  binaryPath: string,
  spawner: ProcessSpawner,
): Promise<CodexCatalogProbeResult> {
  const client = new CodexAppServerClient({ binaryPath, spawner });
  try {
    return await client.probeCatalog();
  } finally {
    await client.dispose();
  }
}

export async function fastVerifyCodexEnvironment(
  cached: AntigravityEnvironmentSnapshot,
  deps: CodexProbeDependencies & { maxAgeMs?: number } = {},
): Promise<{
  snapshot: AntigravityEnvironmentSnapshot;
  needsBackgroundRefresh: boolean;
}> {
  const spawner = deps.spawner ?? defaultProcessSpawner;
  const preferredModelId = getPreferredCodexModelId();
  const checkedAt = Date.now();
  const maxAgeMs = deps.maxAgeMs ?? MODELS_CACHE_TTL_MS;
  const customPath = (
    deps.customBinaryPath ?? getCodexCustomBinaryPath()
  ).trim();

  try {
    const binaryPath = await findCodexBinary(
      {
        ...deps,
        customBinaryPath: customPath,
        cachedBinaryPath: cached.binaryPath ?? undefined,
      },
      false,
    );
    if (!binaryPath) {
      return {
        snapshot: {
          status: "not_installed",
          binaryPath: null,
          version: null,
          models: [],
          activeModelId: preferredModelId,
          tierName: null,
          checkedAt,
        },
        needsBackgroundRefresh: false,
      };
    }

    if (
      (customPath && customPath !== cached.binaryPath) ||
      binaryPath !== cached.binaryPath ||
      cached.models.length === 0
    ) {
      return {
        snapshot: {
          ...cached,
          status: "checking",
          binaryPath,
          activeModelId: preferredModelId || cached.activeModelId,
        },
        needsBackgroundRefresh: true,
      };
    }

    const [versionRes, loginRes] = await Promise.all([
      runProcessCapture(
        { command: binaryPath, arguments: ["--version"], timeoutMs: 4000 },
        spawner,
      ),
      runProcessCapture(
        {
          command: binaryPath,
          arguments: ["login", "status"],
          timeoutMs: 4000,
        },
        spawner,
      ),
    ]);

    const version =
      versionRes.exitCode === 0
        ? parseVersionOutput(`${versionRes.stdout}\n${versionRes.stderr}`)
        : null;
    if (versionRes.exitCode !== 0 && !version) {
      return {
        snapshot: {
          status: "error",
          binaryPath,
          version: null,
          models: [],
          activeModelId: preferredModelId,
          tierName: null,
          errorMessage:
            versionRes.stderr.trim() ||
            versionRes.stdout.trim() ||
            `codex --version exited with code ${versionRes.exitCode}`,
          checkedAt,
        },
        needsBackgroundRefresh: false,
      };
    }

    const loginCombined = `${loginRes.stdout}\n${loginRes.stderr}`.trim();
    if (!isCodexLoggedInStatus(loginCombined, loginRes.exitCode)) {
      return {
        snapshot: {
          status: "need_login",
          binaryPath,
          version: version ?? cached.version,
          models: [],
          activeModelId: preferredModelId,
          tierName: null,
          checkedAt,
        },
        needsBackgroundRefresh: false,
      };
    }

    const resolvedVersion = version ?? cached.version;
    const versionChanged = Boolean(
      version && cached.version && version !== cached.version,
    );
    const missingEffortMetadata = cached.models.every(
      (model) => !model.supportedReasoningEfforts?.length,
    );
    const isExpired =
      cached.checkedAt <= 0 || checkedAt - cached.checkedAt >= maxAgeMs;

    return {
      snapshot: {
        ...cached,
        status: "ready",
        binaryPath,
        version: resolvedVersion,
        activeModelId: resolveActiveModelId(
          cached.models,
          preferredModelId,
          cached.activeModelId,
        ),
        errorMessage: undefined,
      },
      needsBackgroundRefresh:
        versionChanged || isExpired || missingEffortMetadata,
    };
  } catch (error) {
    return {
      snapshot: {
        status: "error",
        binaryPath: cached.binaryPath,
        version: cached.version,
        models: [],
        activeModelId: preferredModelId,
        tierName: null,
        errorMessage: error instanceof Error ? error.message : String(error),
        checkedAt,
      },
      needsBackgroundRefresh: false,
    };
  }
}

export async function detectCodexEnvironment(
  deps: CodexProbeDependencies = {},
): Promise<AntigravityEnvironmentSnapshot> {
  const spawner = deps.spawner ?? defaultProcessSpawner;
  const preferredModelId = getPreferredCodexModelId();
  const checkedAt = Date.now();

  try {
    const binaryPath = await findCodexBinary(deps, true);
    if (!binaryPath) {
      return {
        status: "not_installed",
        binaryPath: null,
        version: null,
        models: [],
        activeModelId: preferredModelId,
        tierName: null,
        checkedAt,
      };
    }

    const [versionRes, loginRes] = await Promise.all([
      runProcessCapture(
        { command: binaryPath, arguments: ["--version"], timeoutMs: 6000 },
        spawner,
      ),
      runProcessCapture(
        {
          command: binaryPath,
          arguments: ["login", "status"],
          timeoutMs: 6000,
        },
        spawner,
      ),
    ]);

    const version =
      versionRes.exitCode === 0
        ? parseVersionOutput(`${versionRes.stdout}\n${versionRes.stderr}`)
        : null;
    if (versionRes.exitCode !== 0 && !version) {
      return {
        status: "error",
        binaryPath,
        version: null,
        models: [],
        activeModelId: preferredModelId,
        tierName: null,
        errorMessage:
          versionRes.stderr.trim() ||
          versionRes.stdout.trim() ||
          `codex --version exited with code ${versionRes.exitCode}`,
        checkedAt,
      };
    }

    deps.onPartialSnapshot?.({
      status: "checking",
      binaryPath,
      version,
      models: [],
      activeModelId: preferredModelId,
      tierName: null,
      checkedAt,
    });

    const loginCombined = `${loginRes.stdout}\n${loginRes.stderr}`.trim();
    if (!isCodexLoggedInStatus(loginCombined, loginRes.exitCode)) {
      return {
        status: "need_login",
        binaryPath,
        version,
        models: [],
        activeModelId: preferredModelId,
        tierName: null,
        checkedAt,
      };
    }

    const catalog = deps.probeCatalog
      ? await deps.probeCatalog(binaryPath)
      : await defaultProbeCatalog(binaryPath, spawner);

    if (catalog.requiresAuth && catalog.models.length === 0) {
      return {
        status: "need_login",
        binaryPath,
        version,
        models: [],
        activeModelId: preferredModelId,
        tierName: null,
        checkedAt,
      };
    }

    return {
      status: "ready",
      binaryPath,
      version,
      models: catalog.models,
      activeModelId: resolveActiveModelId(
        catalog.models,
        preferredModelId,
        catalog.defaultModelId,
      ),
      tierName: catalog.tierName,
      checkedAt,
    };
  } catch (error) {
    return {
      status: "error",
      binaryPath: null,
      version: null,
      models: [],
      activeModelId: preferredModelId,
      tierName: null,
      errorMessage: error instanceof Error ? error.message : String(error),
      checkedAt,
    };
  }
}

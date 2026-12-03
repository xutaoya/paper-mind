import { getPref } from "../../utils/prefs";
import type {
  AntigravityEnvironmentSnapshot,
  AntigravityModelInfo,
  AntigravityPlatform,
  ProcessSpawner,
} from "./AntigravityTypes";
import {
  defaultProcessSpawner,
  detectHostPlatform,
  getEnvVar,
  getUserHomeDirectory,
  getWindowsSystemBinaryPath,
  runProcessCapture,
} from "./AntigravitySubprocess";

const MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const VERSION_PATTERN = /v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/;

export interface BinaryProbeDependencies {
  platform?: AntigravityPlatform;
  homeDir?: string;
  localAppData?: string;
  customBinaryPath?: string;
  cachedBinaryPath?: string;
  fileExists?: (path: string) => Promise<boolean>;
  spawner?: ProcessSpawner;
  onPartialSnapshot?: (partial: AntigravityEnvironmentSnapshot) => void;
}

export function selectBestWindowsExecutable(
  candidates: readonly string[],
): string | null {
  const rank = (filePath: string): number => {
    const lower = filePath.toLowerCase();
    if (lower.endsWith(".exe")) return 0;
    if (lower.endsWith(".com")) return 1;
    if (lower.endsWith(".cmd") || lower.endsWith(".bat")) return 2;
    return 3;
  };
  let best: string | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const currentRank = rank(trimmed);
    if (currentRank < bestRank) {
      best = trimmed;
      bestRank = currentRank;
      if (bestRank === 0) break;
    }
  }
  return best;
}

export function getDefaultCandidatePaths(
  platform: AntigravityPlatform,
  homeDir: string,
  localAppData = "",
): string[] {
  const candidates: string[] = [];
  if (platform === "windows") {
    if (homeDir) {
      candidates.push(`${homeDir}\\.local\\bin\\agy.exe`);
      candidates.push(`${homeDir}\\.antigravity\\bin\\agy.exe`);
    }
    if (localAppData) {
      candidates.push(`${localAppData}\\Programs\\antigravity\\agy.exe`);
      candidates.push(`${localAppData}\\antigravity\\bin\\agy.exe`);
      candidates.push(`${localAppData}\\Programs\\Antigravity\\bin\\agy.exe`);
      candidates.push(`${localAppData}\\Programs\\Antigravity\\bin\\agy.cmd`);
      candidates.push(`${localAppData}\\Programs\\antigravity\\agy.cmd`);
    }
    if (homeDir) {
      candidates.push(`${homeDir}\\.local\\bin\\agy.cmd`);
    }
  } else {
    if (homeDir) {
      candidates.push(`${homeDir}/.local/bin/agy`);
      candidates.push(`${homeDir}/.antigravity/bin/agy`);
    }
    candidates.push("/opt/homebrew/bin/agy");
    candidates.push("/usr/local/bin/agy");
    candidates.push("/usr/bin/agy");
  }
  return candidates;
}

export function parseVersionOutput(output: string): string | null {
  const trimmed = output.trim();
  if (!trimmed) return null;
  const match = trimmed.match(VERSION_PATTERN);
  return match ? match[1] : trimmed.split(/\r?\n/)[0].trim() || null;
}

export function parseModelsOutput(output: string): AntigravityModelInfo[] {
  const models: AntigravityModelInfo[] = [];
  const seen = new Set<string>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (
      !line ||
      /^fetching\b/i.test(line) ||
      /^available\b/i.test(line) ||
      /^[-=]+$/.test(line)
    ) {
      continue;
    }
    let modelId = "";
    let name = "";
    if (line.includes("\t")) {
      const [idPart, ...rest] = line.split("\t");
      modelId = idPart.trim();
      name = rest.join(" ").trim() || modelId;
    } else {
      const parts = line.split(/\s{2,}/);
      if (parts.length >= 2) {
        modelId = parts[0].trim();
        name = parts.slice(1).join(" ").trim();
      } else if (/^[a-z0-9][a-z0-9._-]+$/i.test(line)) {
        modelId = line;
        name = line;
      } else {
        continue;
      }
    }
    if (!modelId || !/^[a-z0-9][a-z0-9._:/-]+$/i.test(modelId)) {
      continue;
    }
    if (seen.has(modelId)) continue;
    seen.add(modelId);
    models.push({ modelId, name: name || modelId });
  }
  return models;
}

export function isAuthRequiredError(output: string): boolean {
  return /(?:auth(?:entication)?\s+required|not\s+logged\s+in|please\s+log\s*in|sign\s*in|unauthenticated|login\s+required|credentials?\s+not\s+found)/i.test(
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

export function getAntigravityCustomBinaryPath(): string {
  try {
    return String(getPref("antigravityBinaryPath") || "").trim();
  } catch {
    return "";
  }
}

export async function findAntigravityBinary(
  deps: BinaryProbeDependencies = {},
  useShellLookup = true,
): Promise<string | null> {
  const fileExists = deps.fileExists ?? defaultFileExists;
  const customPath = (
    deps.customBinaryPath ?? getAntigravityCustomBinaryPath()
  ).trim();
  const checkedPaths = new Set<string>();
  const exists = (path: string): Promise<boolean> => {
    if (!path || checkedPaths.has(path)) return Promise.resolve(false);
    checkedPaths.add(path);
    return fileExists(path);
  };
  for (const path of [customPath, deps.cachedBinaryPath || ""]) {
    if (await exists(path)) return path;
  }

  const platform = deps.platform ?? detectHostPlatform();
  const homeDir = deps.homeDir ?? getUserHomeDirectory();
  const localAppData = deps.localAppData ?? getEnvVar("LOCALAPPDATA");
  for (const candidate of getDefaultCandidatePaths(
    platform,
    homeDir,
    localAppData,
  )) {
    if (await exists(candidate)) {
      return candidate;
    }
  }

  if (!useShellLookup) {
    // Check the inherited PATH without launching a login shell on the fast path.
    const windows = platform === "windows";
    const inheritedPath = windows
      ? getEnvVar("Path") || getEnvVar("PATH")
      : getEnvVar("PATH");
    let windowsCmdFallback: string | null = null;
    for (const entry of inheritedPath.split(windows ? ";" : ":")) {
      const dir = entry
        .trim()
        .replace(/^"|"$/g, "")
        .replace(/[\\/]$/, "");
      if (!dir) continue;
      const candidate = windows ? `${dir}\\agy.exe` : `${dir}/agy`;
      if (await exists(candidate)) return candidate;
      if (windows && !windowsCmdFallback) {
        const cmdCandidate = `${dir}\\agy.cmd`;
        if (await exists(cmdCandidate)) {
          windowsCmdFallback = cmdCandidate;
        }
      }
    }
    return windowsCmdFallback;
  }

  const spawner = deps.spawner ?? defaultProcessSpawner;
  try {
    const result =
      platform === "windows"
        ? await runProcessCapture(
            {
              command: getWindowsSystemBinaryPath("System32\\where.exe"),
              arguments: ["agy"],
              timeoutMs: 4000,
            },
            spawner,
          )
        : await runProcessCapture(
            {
              command: "/bin/bash",
              arguments: ["-lc", "command -v agy"],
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

function getPreferredModelId(): string {
  try {
    return String(getPref("antigravityModel") || "").trim();
  } catch {
    return "";
  }
}

function resolveActiveModelId(
  models: AntigravityModelInfo[],
  preferred: string,
  fallback = preferred,
): string {
  return (
    [preferred, fallback].find((id) =>
      models.some((model) => model.modelId === id),
    ) ??
    models[0]?.modelId ??
    fallback
  );
}

function emptySnapshot(
  checkedAt: number,
  activeModelId: string,
): AntigravityEnvironmentSnapshot {
  return {
    status: "not_installed",
    binaryPath: null,
    version: null,
    models: [],
    activeModelId,
    tierName: null,
    checkedAt,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function probeVersion(
  binaryPath: string,
  timeoutMs: number,
  spawner: ProcessSpawner,
): Promise<{ version: string | null; exitCode: number; error?: string }> {
  try {
    const { stdout, stderr, exitCode } = await runProcessCapture(
      {
        command: binaryPath,
        arguments: ["--version"],
        timeoutMs,
        skipProxyProbe: true,
      },
      spawner,
    );
    const output = `${stdout}\n${stderr}`;
    const version =
      exitCode === 0
        ? parseVersionOutput(output)
        : (output.match(VERSION_PATTERN)?.[1] ?? null);
    return {
      version,
      exitCode,
      error:
        exitCode !== 0 && !version
          ? stderr.trim() ||
            stdout.trim() ||
            `agy --version exited with code ${exitCode}`
          : undefined,
    };
  } catch (error) {
    return { version: null, exitCode: -1, error: errorMessage(error) };
  }
}

export async function detectAntigravityEnvironment(
  deps: BinaryProbeDependencies = {},
): Promise<AntigravityEnvironmentSnapshot> {
  const spawner = deps.spawner ?? defaultProcessSpawner;
  const base = emptySnapshot(Date.now(), getPreferredModelId());

  try {
    base.binaryPath = await findAntigravityBinary(deps);
    if (!base.binaryPath) return base;

    let modelsFinished = false;
    const versionProbe = probeVersion(base.binaryPath, 8000, spawner).then(
      (result) => {
        base.version = result.version;
        if (!modelsFinished && result.exitCode === 0 && result.version) {
          try {
            deps.onPartialSnapshot?.({ ...base, status: "checking" });
          } catch {
            // A listener failure should not interrupt detection.
          }
        }
        return result;
      },
    );
    const modelsProbe = runProcessCapture(
      {
        command: base.binaryPath,
        arguments: ["models"],
        timeoutMs: 45_000,
      },
      spawner,
    ).then(
      (result) => {
        modelsFinished = true;
        return { result };
      },
      (error: unknown) => {
        modelsFinished = true;
        return { error: errorMessage(error) };
      },
    );
    const [version, modelsProbeResult] = await Promise.all([
      versionProbe,
      modelsProbe,
    ]);
    if ("error" in modelsProbeResult) {
      if (isAuthRequiredError(modelsProbeResult.error)) {
        return { ...base, status: "need_login" };
      }
      return {
        ...base,
        status: "error",
        errorMessage: version.error ?? modelsProbeResult.error,
      };
    }

    const { stdout, stderr, exitCode } = modelsProbeResult.result;
    if (isAuthRequiredError(`${stdout}\n${stderr}`)) {
      return { ...base, status: "need_login" };
    }
    const models = parseModelsOutput(stdout);
    if (
      (exitCode !== 0 && models.length === 0) ||
      (version.error !== undefined && (exitCode !== 0 || models.length === 0))
    ) {
      return {
        ...base,
        status: "error",
        errorMessage:
          version.error ??
          (stderr.trim() ||
            stdout.trim() ||
            `agy models exited with code ${exitCode}`),
      };
    }

    return {
      ...base,
      status: "ready",
      models,
      activeModelId: resolveActiveModelId(models, base.activeModelId),
    };
  } catch (error) {
    return {
      ...base,
      status: "error",
      errorMessage: errorMessage(error),
    };
  }
}

export async function fastVerifyAntigravityEnvironment(
  cached: AntigravityEnvironmentSnapshot,
  deps: BinaryProbeDependencies & { maxAgeMs?: number } = {},
): Promise<{
  snapshot: AntigravityEnvironmentSnapshot;
  needsBackgroundRefresh: boolean;
}> {
  const preferredModelId = getPreferredModelId();
  const base = emptySnapshot(Date.now(), preferredModelId);
  const customBinaryPath = (
    deps.customBinaryPath ?? getAntigravityCustomBinaryPath()
  ).trim();

  try {
    const binaryPath = await findAntigravityBinary(
      {
        ...deps,
        customBinaryPath,
        cachedBinaryPath: cached.binaryPath ?? undefined,
      },
      false,
    );
    base.binaryPath = binaryPath;
    if (!binaryPath) {
      return { snapshot: base, needsBackgroundRefresh: false };
    }
    if (
      (customBinaryPath && customBinaryPath !== cached.binaryPath) ||
      binaryPath !== cached.binaryPath ||
      cached.models.length === 0
    ) {
      return {
        snapshot: { ...cached, binaryPath, status: "checking" },
        needsBackgroundRefresh: true,
      };
    }

    const result = await probeVersion(
      binaryPath,
      4000,
      deps.spawner ?? defaultProcessSpawner,
    );
    if (result.error !== undefined) {
      return {
        snapshot: { ...base, status: "error", errorMessage: result.error },
        needsBackgroundRefresh: false,
      };
    }
    const version = result.version ?? cached.version;
    return {
      snapshot: {
        ...cached,
        status: "ready",
        binaryPath,
        version,
        activeModelId: resolveActiveModelId(
          cached.models,
          preferredModelId,
          cached.activeModelId,
        ),
      },
      needsBackgroundRefresh:
        version !== cached.version ||
        Date.now() - cached.checkedAt >= (deps.maxAgeMs ?? MODELS_CACHE_TTL_MS),
    };
  } catch (error) {
    return {
      snapshot: { ...base, status: "error", errorMessage: errorMessage(error) },
      needsBackgroundRefresh: false,
    };
  }
}

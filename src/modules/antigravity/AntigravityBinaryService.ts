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
  runProcessCapture,
} from "./AntigravitySubprocess";

export interface BinaryProbeDependencies {
  platform?: AntigravityPlatform;
  homeDir?: string;
  localAppData?: string;
  customBinaryPath?: string;
  fileExists?: (path: string) => Promise<boolean>;
  spawner?: ProcessSpawner;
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
  const match = trimmed.match(/v?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/);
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

export async function findAntigravityBinary(
  deps: BinaryProbeDependencies = {},
): Promise<string | null> {
  const platform = deps.platform ?? detectHostPlatform();
  const homeDir = deps.homeDir ?? getUserHomeDirectory();
  const localAppData = deps.localAppData ?? getEnvVar("LOCALAPPDATA");
  const fileExists = deps.fileExists ?? defaultFileExists;
  const spawner = deps.spawner ?? defaultProcessSpawner;
  const customPath = (
    deps.customBinaryPath ??
    (typeof Zotero !== "undefined"
      ? String(getPref("antigravityBinaryPath") || "")
      : "")
  ).trim();

  if (customPath && (await fileExists(customPath))) {
    return customPath;
  }

  for (const candidate of getDefaultCandidatePaths(
    platform,
    homeDir,
    localAppData,
  )) {
    if (await fileExists(candidate)) {
      return candidate;
    }
  }

  try {
    const result =
      platform === "windows"
        ? await runProcessCapture(
            {
              command: "C:\\Windows\\System32\\where.exe",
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
      const found = result.stdout.trim().split(/\r?\n/)[0]?.trim();
      if (found) return found;
    }
  } catch {
    // Ignore shell lookup errors.
  }

  return null;
}

export async function detectAntigravityEnvironment(
  deps: BinaryProbeDependencies = {},
): Promise<AntigravityEnvironmentSnapshot> {
  const spawner = deps.spawner ?? defaultProcessSpawner;
  const activeModelId =
    typeof Zotero !== "undefined"
      ? String(getPref("antigravityModel") || "").trim()
      : "";
  const checkedAt = Date.now();

  try {
    const binaryPath = await findAntigravityBinary(deps);
    if (!binaryPath) {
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

    const versionRes = await runProcessCapture(
      {
        command: binaryPath,
        arguments: ["--version"],
        timeoutMs: 8000,
      },
      spawner,
    );
    const version = parseVersionOutput(
      `${versionRes.stdout}\n${versionRes.stderr}`,
    );
    if (versionRes.exitCode !== 0 && !version) {
      return {
        status: "error",
        binaryPath,
        version: null,
        models: [],
        activeModelId,
        tierName: null,
        errorMessage:
          versionRes.stderr.trim() ||
          `agy --version exited with code ${versionRes.exitCode}`,
        checkedAt,
      };
    }

    const modelsRes = await runProcessCapture(
      {
        command: binaryPath,
        arguments: ["models"],
        timeoutMs: 45_000,
      },
      spawner,
    );
    const combined = `${modelsRes.stdout}\n${modelsRes.stderr}`.trim();
    const models = parseModelsOutput(modelsRes.stdout);

    if (modelsRes.exitCode !== 0 && models.length === 0) {
      if (isAuthRequiredError(combined)) {
        return {
          status: "need_login",
          binaryPath,
          version,
          models: [],
          activeModelId,
          tierName: null,
          checkedAt,
        };
      }
      return {
        status: "error",
        binaryPath,
        version,
        models: [],
        activeModelId,
        tierName: null,
        errorMessage:
          modelsRes.stderr.trim() ||
          modelsRes.stdout.trim() ||
          `agy models exited with code ${modelsRes.exitCode}`,
        checkedAt,
      };
    }

    if (models.length === 0 && isAuthRequiredError(combined)) {
      return {
        status: "need_login",
        binaryPath,
        version,
        models: [],
        activeModelId,
        tierName: null,
        checkedAt,
      };
    }

    return {
      status: "ready",
      binaryPath,
      version,
      models,
      activeModelId:
        activeModelId && models.some((m) => m.modelId === activeModelId)
          ? activeModelId
          : models[0]?.modelId || activeModelId,
      tierName: null,
      checkedAt,
    };
  } catch (error) {
    return {
      status: "error",
      binaryPath: null,
      version: null,
      models: [],
      activeModelId,
      tierName: null,
      errorMessage: error instanceof Error ? error.message : String(error),
      checkedAt,
    };
  }
}

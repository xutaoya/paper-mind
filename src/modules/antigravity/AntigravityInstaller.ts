import type {
  AntigravityEnvironmentSnapshot,
  AntigravityPlatform,
  ProcessSpawner,
} from "./AntigravityTypes";
import {
  defaultProcessSpawner,
  detectHostPlatform,
  getWindowsSystemBinaryPath,
  runProcessCapture,
} from "./AntigravitySubprocess";
import {
  detectAntigravityEnvironment,
  parseVersionOutput,
  type BinaryProbeDependencies,
} from "./AntigravityBinaryService";

const ANSI_ESCAPE_RE = new RegExp(
  `${String.fromCharCode(0x1b)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);

function sanitizeCliLogLine(line: string): string {
  return line.replace(ANSI_ESCAPE_RE, "").replace(/\r/g, "");
}

export const OFFICIAL_INSTALL_SCRIPT_URL_UNIX =
  "https://antigravity.google/cli/install.sh";
export const OFFICIAL_INSTALL_SCRIPT_URL_WINDOWS =
  "https://antigravity.google/cli/install.ps1";
export const OFFICIAL_INSTALL_DOCS_URL =
  "https://antigravity.google/docs/getting-started";

export function getOfficialInstallCommand(
  platform: AntigravityPlatform = detectHostPlatform(),
): string {
  if (platform === "windows") {
    return `irm ${OFFICIAL_INSTALL_SCRIPT_URL_WINDOWS} | iex`;
  }
  return `curl -fsSL ${OFFICIAL_INSTALL_SCRIPT_URL_UNIX} | bash`;
}

export function extractAuthUrlFromLine(line: string): string | null {
  const match = line.match(/https:\/\/[^\s"'<>()]+/i);
  if (!match) return null;
  const url = match[0].replace(/[.,;:!?]+$/, "");
  try {
    const parsed = new URL(url);
    if (
      parsed.hostname.endsWith("google.com") ||
      parsed.hostname.endsWith("antigravity.google") ||
      parsed.hostname.endsWith("googleapis.com")
    ) {
      return url;
    }
  } catch {
    return null;
  }
  return null;
}

export interface InstallerOptions {
  platform?: AntigravityPlatform;
  onLog?: (line: string) => void;
  abortSignal?: AbortSignal;
  spawner?: ProcessSpawner;
  probeDeps?: BinaryProbeDependencies;
}

export async function installOfficialAntigravityCli(
  options: InstallerOptions = {},
): Promise<{
  success: boolean;
  exitCode: number;
  snapshot: AntigravityEnvironmentSnapshot;
  errorMessage?: string;
}> {
  const platform = options.platform ?? detectHostPlatform();
  const spawner = options.spawner ?? defaultProcessSpawner;
  const commandText = getOfficialInstallCommand(platform);

  options.onLog?.(`$ ${commandText}`);

  const spawnArgs =
    platform === "windows"
      ? {
          command: getWindowsSystemBinaryPath(
            "System32\\WindowsPowerShell\\v1.0\\powershell.exe",
          ),
          arguments: [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            commandText,
          ],
        }
      : {
          command: "/bin/bash",
          arguments: ["-lc", commandText],
        };

  const result = await runProcessCapture(
    {
      ...spawnArgs,
      stderr: "stdout",
      abortSignal: options.abortSignal,
      timeoutMs: 180_000,
      onLine: (line) => options.onLog?.(line),
    },
    spawner,
  );

  const snapshot = await detectAntigravityEnvironment({
    ...options.probeDeps,
    platform,
    spawner,
  });

  if (result.exitCode !== 0 || snapshot.status === "not_installed") {
    return {
      success: false,
      exitCode: result.exitCode,
      snapshot,
      errorMessage:
        result.stderr.trim() ||
        result.stdout.trim().split(/\r?\n/).slice(-3).join(" ") ||
        `Installer exited with code ${result.exitCode}`,
    };
  }

  return {
    success: true,
    exitCode: result.exitCode,
    snapshot,
  };
}

export async function loginOfficialAntigravityCli(options: {
  binaryPath: string;
  onLog?: (line: string) => void;
  onAuthUrl?: (url: string) => void;
  abortSignal?: AbortSignal;
  spawner?: ProcessSpawner;
  probeDeps?: BinaryProbeDependencies;
}): Promise<{
  success: boolean;
  exitCode: number;
  snapshot: AntigravityEnvironmentSnapshot;
  errorMessage?: string;
}> {
  const spawner = options.spawner ?? defaultProcessSpawner;
  let openedUrl = false;
  options.onLog?.(`$ ${options.binaryPath} acp --login`);

  const result = await runProcessCapture(
    {
      command: options.binaryPath,
      arguments: ["acp", "--login"],
      stderr: "stdout",
      keepStdinOpen: true,
      abortSignal: options.abortSignal,
      timeoutMs: 300_000,
      onLine: (line) => {
        options.onLog?.(line);
        if (!openedUrl) {
          const authUrl = extractAuthUrlFromLine(line);
          if (authUrl) {
            openedUrl = true;
            options.onAuthUrl?.(authUrl);
          }
        }
      },
    },
    spawner,
  );

  const snapshot = await detectAntigravityEnvironment({
    ...options.probeDeps,
    customBinaryPath: options.binaryPath,
    spawner,
  });

  if (result.exitCode !== 0 || snapshot.status !== "ready") {
    return {
      success: false,
      exitCode: result.exitCode,
      snapshot,
      errorMessage:
        result.stderr.trim() ||
        result.stdout.trim().split(/\r?\n/).slice(-3).join(" ") ||
        `Login exited with code ${result.exitCode}`,
    };
  }

  return {
    success: true,
    exitCode: result.exitCode,
    snapshot,
  };
}

export async function updateOfficialAntigravityCli(options: {
  binaryPath: string;
  currentSnapshot?: AntigravityEnvironmentSnapshot;
  onLog?: (line: string) => void;
  abortSignal?: AbortSignal;
  spawner?: ProcessSpawner;
  probeDeps?: BinaryProbeDependencies;
}): Promise<{
  success: boolean;
  exitCode: number;
  snapshot: AntigravityEnvironmentSnapshot;
  alreadyLatest?: boolean;
  previousVersion?: string | null;
  errorMessage?: string;
}> {
  const spawner = options.spawner ?? defaultProcessSpawner;
  const previousVersion = options.currentSnapshot?.version ?? null;
  options.onLog?.(`$ ${options.binaryPath} update`);

  const result = await runProcessCapture(
    {
      command: options.binaryPath,
      arguments: ["update"],
      stderr: "stdout",
      abortSignal: options.abortSignal,
      timeoutMs: 180_000,
      onLine: (line) => {
        const cleaned = sanitizeCliLogLine(line);
        if (cleaned.trim()) {
          options.onLog?.(cleaned);
        }
      },
    },
    spawner,
  );

  const combinedOutput = `${result.stdout}\n${result.stderr}`.trim();
  const outputSaysLatest =
    /already\s+(on\s+)?the\s+latest|up[- ]to[- ]date/i.test(combinedOutput);

  let snapshot: AntigravityEnvironmentSnapshot;
  let alreadyLatest = false;

  if (
    result.exitCode === 0 &&
    options.currentSnapshot?.status === "ready" &&
    options.currentSnapshot.models.length > 0
  ) {
    const verCheck = await runProcessCapture(
      {
        command: options.binaryPath,
        arguments: ["--version"],
        timeoutMs: 8_000,
        skipProxyProbe: true,
        abortSignal: options.abortSignal,
      },
      spawner,
    );
    const nextVersion =
      verCheck.exitCode === 0
        ? parseVersionOutput(verCheck.stdout || verCheck.stderr)
        : null;

    if (
      (nextVersion && previousVersion && nextVersion === previousVersion) ||
      outputSaysLatest
    ) {
      alreadyLatest = true;
      snapshot = {
        ...options.currentSnapshot,
        version: nextVersion || options.currentSnapshot.version,
        checkedAt: Date.now(),
      };
    } else {
      snapshot = await detectAntigravityEnvironment({
        ...options.probeDeps,
        customBinaryPath: options.binaryPath,
        spawner,
      });
    }
  } else {
    snapshot = await detectAntigravityEnvironment({
      ...options.probeDeps,
      customBinaryPath: options.binaryPath,
      spawner,
    });
  }

  return {
    success: result.exitCode === 0,
    exitCode: result.exitCode,
    snapshot,
    alreadyLatest: result.exitCode === 0 ? alreadyLatest : undefined,
    previousVersion,
    errorMessage:
      result.exitCode === 0
        ? undefined
        : sanitizeCliLogLine(
            result.stderr.trim() ||
              result.stdout.trim().split(/\r?\n/).slice(-3).join(" ") ||
              `Update exited with code ${result.exitCode}`,
          ),
  };
}

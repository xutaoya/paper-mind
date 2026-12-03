import type {
  AntigravityEnvironmentSnapshot,
  AntigravityPlatform,
  ProcessSpawner,
} from "../antigravity/AntigravityTypes";
import {
  defaultProcessSpawner,
  detectHostPlatform,
  getWindowsSystemBinaryPath,
  runProcessCapture,
} from "../antigravity/AntigravitySubprocess";
import {
  detectCodexEnvironment,
  type CodexProbeDependencies,
} from "./CodexBinaryService";
import { parseVersionOutput } from "../antigravity/AntigravityBinaryService";

const ANSI_ESCAPE_RE = new RegExp(
  `${String.fromCharCode(0x1b)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);

function sanitizeCliLogLine(line: string): string {
  return line.replace(ANSI_ESCAPE_RE, "").replace(/\r/g, "");
}

export const CODEX_OFFICIAL_INSTALL_COMMAND = "npm install -g @openai/codex";

export function getCodexOfficialInstallCommand(): string {
  return CODEX_OFFICIAL_INSTALL_COMMAND;
}

export function extractCodexAuthUrlFromLine(line: string): string | null {
  const match = line.match(/https:\/\/[^\s"'<>()]+/i);
  if (!match) return null;
  const url = match[0].replace(/[.,;:!?]+$/, "");
  try {
    const parsed = new URL(url);
    if (
      parsed.hostname.endsWith("openai.com") ||
      parsed.hostname.endsWith("chatgpt.com")
    ) {
      return url;
    }
  } catch {
    return null;
  }
  return null;
}

export interface CodexInstallerOptions {
  platform?: AntigravityPlatform;
  onLog?: (line: string) => void;
  abortSignal?: AbortSignal;
  spawner?: ProcessSpawner;
  probeDeps?: CodexProbeDependencies;
}

export async function installOfficialCodexCli(
  options: CodexInstallerOptions = {},
): Promise<{
  success: boolean;
  exitCode: number;
  snapshot: AntigravityEnvironmentSnapshot;
  errorMessage?: string;
}> {
  const platform = options.platform ?? detectHostPlatform();
  const spawner = options.spawner ?? defaultProcessSpawner;
  const commandText = getCodexOfficialInstallCommand();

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

  const snapshot = await detectCodexEnvironment({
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

export async function loginOfficialCodexCli(options: {
  binaryPath: string;
  onLog?: (line: string) => void;
  onAuthUrl?: (url: string) => void;
  abortSignal?: AbortSignal;
  spawner?: ProcessSpawner;
  probeDeps?: CodexProbeDependencies;
}): Promise<{
  success: boolean;
  exitCode: number;
  snapshot: AntigravityEnvironmentSnapshot;
  errorMessage?: string;
}> {
  const spawner = options.spawner ?? defaultProcessSpawner;
  let openedUrl = false;
  options.onLog?.(`$ ${options.binaryPath} login`);

  const result = await runProcessCapture(
    {
      command: options.binaryPath,
      arguments: ["login"],
      stderr: "stdout",
      keepStdinOpen: true,
      abortSignal: options.abortSignal,
      timeoutMs: 300_000,
      onLine: (line) => {
        options.onLog?.(line);
        if (!openedUrl) {
          const authUrl = extractCodexAuthUrlFromLine(line);
          if (authUrl) {
            openedUrl = true;
            options.onAuthUrl?.(authUrl);
          }
        }
      },
    },
    spawner,
  );

  const snapshot = await detectCodexEnvironment({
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

export async function updateOfficialCodexCli(options: {
  binaryPath: string;
  currentSnapshot?: AntigravityEnvironmentSnapshot;
  onLog?: (line: string) => void;
  abortSignal?: AbortSignal;
  spawner?: ProcessSpawner;
  probeDeps?: CodexProbeDependencies;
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

    if (nextVersion && previousVersion && nextVersion === previousVersion) {
      alreadyLatest = true;
      snapshot = {
        ...options.currentSnapshot,
        version: nextVersion,
        checkedAt: Date.now(),
      };
    } else {
      snapshot = await detectCodexEnvironment({
        ...options.probeDeps,
        customBinaryPath: options.binaryPath,
        spawner,
      });
    }
  } else {
    snapshot = await detectCodexEnvironment({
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

import { spawn, spawnSync } from "node:child_process";
import { error as logError, log, warn } from "node:console";
import { resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const cliPath = resolve(
  "node_modules/zotero-plugin-scaffold/bin/zotero-plugin.mjs",
);
const isolatedProfileDir = resolve(".scaffold/test/profile");
const MAX_CAPTURED_OUTPUT_CHARS = 32 * 1024;
const DEFAULT_MAX_STARTUP_ATTEMPTS = 2;
const DEFAULT_STAGE_SETTLE_DELAY_MS = 1500;
const DEFAULT_STARTUP_RETRY_DELAY_MS = 2000;

export function isZoteroStartupConnectionFailure(output) {
  if (typeof output !== "string" || !output) {
    return false;
  }
  const hasConnectError =
    /Unable to connect to Zotero\./i.test(output) &&
    /ECONNREFUSED/i.test(output);
  if (!hasConnectError) {
    return false;
  }
  const addonInstalled = /\bInstalled\b[\s\S]*\bas a temporary add-on\b/i.test(
    output,
  );
  const testsCompleted = /\bTest run completed\b/i.test(output);
  return !addonInstalled && !testsCompleted;
}

export function appendBoundedOutput(current, chunk) {
  const combined = current + chunk;
  if (combined.length <= MAX_CAPTURED_OUTPUT_CHARS) {
    return combined;
  }
  return combined.slice(-MAX_CAPTURED_OUTPUT_CHARS);
}

export function cleanupIsolatedZoteroTestProcesses(
  profileDir = isolatedProfileDir,
  platform = process.platform,
) {
  if (!profileDir || platform === "win32") {
    return;
  }
  spawnSync("pkill", ["-9", "-f", profileDir], {
    stdio: "ignore",
  });
}

function parsePositiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function runSingleStageAttempt(stage) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [cliPath, "test", "--no-watch"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PAPERCHAT_ONLINE_RELEASE_UPGRADE_STAGE: stage,
      },
      stdio: ["inherit", "pipe", "pipe"],
    });

    let output = "";
    child.stdout?.on("data", (chunk) => {
      process.stdout.write(chunk);
      output = appendBoundedOutput(output, chunk.toString("utf8"));
    });
    child.stderr?.on("data", (chunk) => {
      process.stderr.write(chunk);
      output = appendBoundedOutput(output, chunk.toString("utf8"));
    });

    child.on("error", rejectRun);
    child.on("close", (code, signal) => {
      resolveRun({
        status: code ?? (signal ? 1 : 0),
        signal,
        output,
      });
    });
  });
}

export async function runStageWithStartupRetry(stage, options = {}) {
  const maxAttempts =
    options.maxAttempts ??
    parsePositiveIntEnv(
      "PAPERCHAT_ZOTERO_TEST_MAX_ATTEMPTS",
      DEFAULT_MAX_STARTUP_ATTEMPTS,
    );
  const retryDelayMs =
    options.retryDelayMs ??
    parsePositiveIntEnv(
      "PAPERCHAT_ZOTERO_TEST_RETRY_DELAY_MS",
      DEFAULT_STARTUP_RETRY_DELAY_MS,
    );
  const runAttempt = options.runAttempt ?? runSingleStageAttempt;
  const cleanup = options.cleanup ?? cleanupIsolatedZoteroTestProcesses;
  const wait = options.wait ?? delay;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    log(
      attempt === 1
        ? `\n[online-release-upgrade] ${stage}`
        : `\n[online-release-upgrade] ${stage} (retry ${attempt}/${maxAttempts})`,
    );
    const result = await runAttempt(stage, attempt);
    if (result.status === 0) {
      return result;
    }

    const canRetry =
      attempt < maxAttempts && isZoteroStartupConnectionFailure(result.output);
    if (!canRetry) {
      return result;
    }

    warn(
      `[online-release-upgrade] ${stage} failed to connect to Zotero during startup (attempt ${attempt}/${maxAttempts}); cleaning up isolated test process and retrying...`,
    );
    cleanup();
    if (retryDelayMs > 0) {
      await wait(retryDelayMs);
    }
  }

  return { status: 1, output: "" };
}

async function main() {
  const stages = ["upgrade", "idempotency"];
  const stageSettleDelayMs = parsePositiveIntEnv(
    "PAPERCHAT_ZOTERO_STAGE_SETTLE_DELAY_MS",
    DEFAULT_STAGE_SETTLE_DELAY_MS,
  );

  for (let index = 0; index < stages.length; index += 1) {
    if (index > 0 && stageSettleDelayMs > 0) {
      await delay(stageSettleDelayMs);
    }
    const result = await runStageWithStartupRetry(stages[index]);
    if (result.status !== 0) {
      process.exit(result.status ?? 1);
    }
  }
}

const isMainModule =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main().catch((err) => {
    logError(err);
    process.exit(1);
  });
}

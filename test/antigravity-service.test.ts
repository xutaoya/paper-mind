import { assert } from "chai";
import {
  destroyAntigravityService,
  getAntigravityService,
} from "../src/modules/antigravity/AntigravityService.ts";
import { config } from "../package.json";
import { registerAntigravityPrefsScripts } from "../src/modules/preferences/AntigravitySettingsUI.ts";

const binaryPath = "/usr/local/bin/agy";
const cacheKey = `${config.prefsPrefix}.antigravityCachedEnv`;
const customPathKey = `${config.prefsPrefix}.antigravityBinaryPath`;
const cachedModels = [{ modelId: "cached-model", name: "Cached model" }];
const freshModels = [{ modelId: "fresh-model", name: "Fresh model" }];
const modelsOutput = "fresh-model\tFresh model\n";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createOutputPipe() {
  const chunks: string[] = [];
  let reader: ((chunk: string) => void) | undefined;
  return {
    readString: () => {
      const chunk = chunks.shift();
      if (chunk !== undefined) return Promise.resolve(chunk);
      return new Promise<string>((resolve) => {
        reader = resolve;
      });
    },
    send: (chunk: string) => {
      if (reader) {
        const receive = reader;
        reader = undefined;
        receive(chunk);
      } else {
        chunks.push(chunk);
      }
    },
  };
}

describe("AntigravityService environment cache", function () {
  const globals = globalThis as Record<string, unknown>;
  const previousGlobals = new Map<string, unknown>();
  const prefs = new Map<string, unknown>();
  const commands: Array<{ command: string; args: string[] }> = [];
  const paths = new Set<string>();
  let modelsProbe: () => Promise<string>;
  let authFailure: string | undefined;

  const subprocess = {
    call: async ({
      command,
      arguments: args,
    }: {
      command: string;
      arguments: string[];
    }) => {
      commands.push({ command, args });
      const stdout = createOutputPipe();
      const finished = deferred();
      const finish = () => {
        stdout.send("");
        finished.resolve();
      };
      if (args[0] === "--version") {
        stdout.send("1.5.18\n");
        finish();
      } else if (args[0] === "models") {
        void modelsProbe().then((output) => {
          stdout.send(output);
          finish();
        });
      }
      return {
        stdout,
        wait: async () => {
          await finished.promise;
          return { exitCode: 0 };
        },
        kill: async () => finish(),
        stdin: {
          close: async () => undefined,
          write: async (line: string) => {
            const { id, method } = JSON.parse(line);
            const results: Record<string, unknown> = {
              initialize: { protocolVersion: 1 },
              "session/new": {
                sessionId: "acp-session",
                models: {
                  availableModels: freshModels,
                  currentModelId: "fresh-model",
                },
                _meta: { antigravity: { tier: { name: "Google AI Pro" } } },
              },
              "session/prompt": { stopReason: "end_turn" },
            };
            const response =
              method === authFailure
                ? {
                    error: { code: -32000, message: "Authentication required" },
                  }
                : { result: results[method] ?? {} };
            stdout.send(
              JSON.stringify({ jsonrpc: "2.0", id, ...response }) + "\n",
            );
          },
        },
      };
    },
  };

  function seedCache(checkedAt = Date.now()) {
    const snapshot = {
      binaryPath,
      version: "1.5.18",
      models: cachedModels,
      activeModelId: "cached-model",
      tierName: null,
      checkedAt,
    };
    prefs.set(cacheKey, JSON.stringify(snapshot));
    return snapshot;
  }

  beforeEach(function () {
    prefs.clear();
    commands.length = 0;
    paths.clear();
    paths.add(binaryPath);
    authFailure = undefined;
    modelsProbe = async () => modelsOutput;
    prefs.set(`${config.prefsPrefix}.antigravityEnableZoteroMcp`, false);
    const host = {
      addon: { data: {} },
      Zotero: {
        isMac: false,
        DataDirectory: { dir: "/zotero" },
        Prefs: {
          get: (key: string) => prefs.get(key),
          set: (key: string, value: unknown) => prefs.set(key, value),
          clear: (key: string) => prefs.delete(key),
        },
      },
      IOUtils: {
        exists: async (path: string) => paths.has(path),
        makeDirectory: async () => undefined,
        writeUTF8: async () => undefined,
      },
      PathUtils: { join: (...parts: string[]) => parts.join("/") },
      ChromeUtils: { importESModule: () => ({ Subprocess: subprocess }) },
      ztoolkit: { log: () => undefined },
    };
    for (const [name, value] of Object.entries(host)) {
      previousGlobals.set(name, globals[name]);
      globals[name] = value;
    }
  });

  afterEach(async function () {
    await destroyAntigravityService();
    for (const [name, value] of previousGlobals) {
      if (value === undefined) delete globals[name];
      else globals[name] = value;
    }
  });

  it("hydrates ready synchronously and deduplicates version checks without a checking flash", async function () {
    const cached = seedCache();
    const service = getAntigravityService();
    assert.deepEqual(service.getSnapshot(), { ...cached, status: "ready" });
    assert.isEmpty(commands);

    const statuses: string[] = [];
    service.subscribeSnapshot(({ status }) => statuses.push(status));
    const verified = await Promise.all([
      service.ensureEnvironmentChecked(),
      service.ensureEnvironmentChecked(),
    ]);
    assert.deepEqual(verified, Array(2).fill({ ...cached, status: "ready" }));
    assert.deepEqual(await service.ensureEnvironmentChecked(), verified[0]);
    assert.deepEqual(commands, [{ command: binaryPath, args: ["--version"] }]);
    assert.notInclude(statuses, "checking");
  });

  it("shows the composer check result in preferences with the preferences window's observer", async function () {
    const finishModels = deferred();
    modelsProbe = async () => {
      await finishModels.promise;
      return modelsOutput;
    };
    const service = getAntigravityService();
    const firstCheck = service.ensureEnvironmentChecked();
    const attributes = new Map<string, string>();
    const tabDotAttributes = new Map<string, string>();
    const badge = {
      textContent: "",
      setAttribute: (key: string, value: string) => attributes.set(key, value),
      removeAttribute: (key: string) => attributes.delete(key),
    };
    const tabDot = {
      setAttribute: (key: string, value: string) =>
        tabDotAttributes.set(key, value),
    };
    const outerSection = { hidden: true };
    const panel = { hidden: false };
    let notifyVisibility = () => {};
    let disconnected = false;
    const win = Object.assign(new EventTarget(), {
      document: {
        getElementById: (id: string) => {
          if (id === "pref-section-external-agents") return outerSection;
          if (id === "pref-external-agent-panel-antigravity") return panel;
          if (id === "pref-antigravity-status-badge") return badge;
          if (id === "pref-external-agent-dot-antigravity") return tabDot;
          return null;
        },
      },
      MutationObserver: class {
        constructor(callback: () => void) {
          notifyVisibility = callback;
        }
        observe() {}
        disconnect() {
          disconnected = true;
        }
      },
    });

    try {
      await registerAntigravityPrefsScripts(win as unknown as Window);
      assert.equal(attributes.get("data-status"), "checking");
      assert.equal(tabDotAttributes.get("data-status"), "checking");
      outerSection.hidden = false;
      notifyVisibility();
      finishModels.resolve();
      await firstCheck;
      assert.equal(attributes.get("data-status"), "ready");
      assert.equal(tabDotAttributes.get("data-status"), "ready");
      assert.deepEqual(
        commands.map(({ args }) => args),
        [["--version"], ["models"]],
      );
    } finally {
      finishModels.resolve();
      await firstCheck;
      win.dispatchEvent(new Event("unload"));
    }
    assert.isTrue(disconnected);
  });

  it("revalidates expired models silently and persists the completed full probe", async function () {
    const cached = seedCache(Date.now() - 25 * 60 * 60 * 1000);
    const finishModels = deferred();
    modelsProbe = async () => {
      await finishModels.promise;
      return modelsOutput;
    };
    const service = getAntigravityService();
    const statuses: string[] = [];
    service.subscribeSnapshot(({ status }) => statuses.push(status));

    try {
      const verified = await service.ensureEnvironmentChecked();
      assert.equal(verified.status, "ready");
      assert.deepEqual(verified.models, cachedModels);
      assert.deepEqual(await service.ensureEnvironmentChecked(), verified);
      assert.deepEqual(JSON.parse(String(prefs.get(cacheKey))), cached);
    } finally {
      finishModels.resolve();
    }
    const refreshed = await service.refreshEnvironment({ force: true });
    assert.deepEqual(refreshed.models, freshModels);
    assert.notInclude(statuses, "checking");
    assert.deepEqual(
      commands.map(({ args }) => args),
      [["--version"], ["--version"], ["models"]],
    );
    assert.deepEqual(
      JSON.parse(String(prefs.get(cacheKey))).models,
      freshModels,
    );
    assert.isAbove(refreshed.checkedAt, cached.checkedAt);
  });

  it("ignores corrupt and incomplete caches and hydrates the next service instance from a full probe", async function () {
    for (const invalid of [
      "{broken",
      JSON.stringify({ binaryPath, models: [{}] }),
    ]) {
      prefs.set(cacheKey, invalid);
      assert.equal(getAntigravityService().getSnapshot().status, "checking");
      await destroyAntigravityService();
    }
    const detected = await getAntigravityService().ensureEnvironmentChecked();
    assert.equal(detected.status, "ready");
    await destroyAntigravityService();
    assert.deepEqual(getAntigravityService().getSnapshot(), detected);
    assert.deepEqual(
      commands.map(({ args }) => args),
      [["--version"], ["models"]],
    );
  });

  it("invalidates a cached installation that disappeared", async function () {
    seedCache();
    paths.clear();
    const snapshot = await getAntigravityService().ensureEnvironmentChecked();
    assert.equal(snapshot.status, "not_installed");
    assert.notOk(prefs.get(cacheKey));
    assert.isEmpty(commands);
  });

  async function assertAuthFailureClearsCache(method: string) {
    seedCache(Date.now() - 25 * 60 * 60 * 1000);
    const finishModels = deferred();
    modelsProbe = async () => {
      await finishModels.promise;
      return modelsOutput;
    };
    authFailure = method;
    const service = getAntigravityService();
    const updates: string[] = [];
    service.subscribeSnapshot(({ status }) => updates.push(status));
    try {
      await service.ensureEnvironmentChecked();
      try {
        await service.runTurn({ sessionId: "chat", content: "Hello" });
        assert.fail("Expected authentication to fail");
      } catch (error) {
        assert.match(String(error), /authentication required/i);
      }
      assert.include(service.getSnapshot(), {
        status: "need_login",
        binaryPath,
        version: "1.5.18",
      });
      assert.include(updates, "need_login");
      assert.notOk(prefs.get(cacheKey));
    } finally {
      finishModels.resolve();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(service.getSnapshot().status, "need_login");
    assert.notOk(prefs.get(cacheKey));
  }

  it("clears the cache and publishes need_login when session/new requires authentication", async function () {
    await assertAuthFailureClearsCache("session/new");
  });

  it("clears the cache and publishes need_login when session/prompt requires authentication", async function () {
    await assertAuthFailureClearsCache("session/prompt");
  });

  it("persists models, active model and tier returned by ACP session/new", async function () {
    seedCache();
    const service = getAntigravityService();
    await service.runTurn({ sessionId: "chat", content: "Hello" });
    await destroyAntigravityService();
    const hydrated = getAntigravityService().getSnapshot();
    assert.include(hydrated, {
      status: "ready",
      tierName: "Google AI Pro",
      activeModelId: "fresh-model",
    });
    assert.deepEqual(hydrated.models, freshModels);
    assert.notInclude(
      commands.map(({ args }) => args[0]),
      "models",
    );
  });

  it("probes the latest custom path even if an older refresh is still pending", async function () {
    seedCache();
    const customPath = "/override/bin/agy";
    paths.add(customPath);
    const oldProbeStarted = deferred();
    const finishOldProbe = deferred();
    modelsProbe = async () => {
      oldProbeStarted.resolve();
      await finishOldProbe.promise;
      return "old-model\tOld model\n";
    };
    const service = getAntigravityService();
    const oldProbe = service.refreshEnvironment({ force: true });
    try {
      await oldProbeStarted.promise;
      prefs.set(customPathKey, customPath);
      modelsProbe = async () => modelsOutput;
      const latest = await service.refreshEnvironment({ force: true });
      assert.equal(latest.binaryPath, customPath);
      assert.deepEqual(latest.models, freshModels);
    } finally {
      finishOldProbe.resolve();
    }
    assert.equal((await oldProbe).binaryPath, customPath);
    assert.equal(service.getSnapshot().binaryPath, customPath);
    assert.deepEqual(
      JSON.parse(String(prefs.get(cacheKey))).models,
      freshModels,
    );
  });
});

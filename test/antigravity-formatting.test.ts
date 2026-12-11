import { assert } from "chai";
import {
  applyAntigravityAcpPlan,
  applyAntigravityToolCallToPlan,
  buildAntigravityToolCallTag,
  classifyAntigravityApprovalTarget,
  createAntigravityExecutionPlan,
  ExternalAgentTurnContent,
  extractReadableToolOutput,
  finalizeAntigravityExecutionPlan,
  formatAntigravityStatsModelName,
  formatAntigravityToolArgs,
  mergeAntigravityToolCallUpdate,
  pickAntigravityPermissionOption,
  renderAntigravityContentSegments,
  resolveAntigravityTurnTokenUsage,
  shouldAutoAllowAntigravityPermission,
  stripAntigravityToolPrefix,
} from "../src/modules/antigravity/AntigravityFormatting.ts";
import { ToolPermissionManager } from "../src/modules/chat/tool-permissions/ToolPermissionManager.ts";

describe("Antigravity formatting & permission helpers", function () {
  it("strips MCP server prefixes from tool names", function () {
    assert.equal(
      stripAntigravityToolPrefix("zotero-papermind/get_paper_section"),
      "get_paper_section",
    );
    assert.equal(
      stripAntigravityToolPrefix("mcp__zotero-papermind__search_items"),
      "search_items",
    );
    assert.equal(
      stripAntigravityToolPrefix("Run mcp_zotero-papermind_get_pages"),
      "get_pages",
    );
    assert.equal(
      stripAntigravityToolPrefix("Run mcp Zotero-papermind Get Paper Metadata"),
      "get_paper_metadata",
    );
    assert.equal(stripAntigravityToolPrefix("get_pages"), "get_pages");
  });

  it("preserves prior tool call details across partial tool_call_update events", function () {
    const initial = {
      toolCallId: "tc-1",
      title: "zotero-papermind/get_pages",
      kind: "read",
      status: "in_progress",
      rawInput: { pages: "1-3" },
      content: "Page 1 content",
      rawOutput: { content: [{ type: "text", text: "Page 1 content" }] },
    };

    const merged = mergeAntigravityToolCallUpdate(initial, {
      toolCallId: "tc-1",
      title: "Tool",
      status: "completed",
      content: "",
    });

    assert.equal(merged.title, "zotero-papermind/get_pages");
    assert.equal(merged.status, "completed");
    assert.deepEqual(merged.rawInput, { pages: "1-3" });
    assert.equal(merged.content, "Page 1 content");
    assert.isDefined(merged.rawOutput);
  });

  it("unwraps MCP text envelopes and JSON-encoded strings into readable output", function () {
    const mcpWrapped = JSON.stringify({
      content: [{ type: "text", text: "Section 3: Method\nKey result: 94.2%" }],
    });
    assert.equal(
      extractReadableToolOutput(mcpWrapped),
      "Section 3: Method\nKey result: 94.2%",
    );
    assert.equal(
      extractReadableToolOutput(undefined, {
        content: [{ type: "text", text: "Abstract text" }],
      }),
      "Abstract text",
    );
    assert.equal(
      extractReadableToolOutput(JSON.stringify("Line 1\nLine 2")),
      "Line 1\nLine 2",
    );
  });

  it("formats object arguments concisely and builds localized tool-call cards", function () {
    assert.equal(
      formatAntigravityToolArgs({ pages: "1-2", include_notes: true }),
      'pages="1-2", include_notes=true',
    );

    const card = buildAntigravityToolCallTag(
      {
        toolCallId: "tc-2",
        title: "zotero-papermind/get_pages",
        status: "completed",
        rawInput: { pages: "5" },
        rawOutput: { content: [{ type: "text", text: "Page 5 body" }] },
      },
      { calling: "调用中...", completed: "已完成", error: "失败" },
    );

    assert.include(card, '<tool-call status="completed" expand-key="tc-2">');
    assert.include(card, "<tool-name>✓ get_pages</tool-name>");
    assert.include(card, '<tool-args>pages="5"</tool-args>');
    assert.include(card, "<tool-status>已完成</tool-status>");
    assert.include(card, "<tool-result>Page 5 body</tool-result>");
  });

  it("isolates tool cards from adjacent markdown headings with blank lines", function () {
    const rendered = renderAntigravityContentSegments(
      [
        { kind: "text", text: "Let me check the paper." },
        {
          kind: "tool",
          id: "tc-3",
          info: {
            toolCallId: "tc-3",
            title: "zotero-papermind/get_outline",
            status: "completed",
            content: "1. Intro",
          },
        },
        { kind: "text", text: "## Summary\n- Bullet 1" },
      ],
      { calling: "调用中...", completed: "已完成", error: "失败" },
    );

    assert.include(rendered, "Let me check the paper.\n\n<tool-call");
    assert.include(rendered, "</tool-call>\n\n## Summary\n- Bullet 1");
  });

  it("streams exact snapshots across split newlines and late tool updates without reformatting earlier cards", function () {
    const labels = { calling: "调用中", completed: "完成", error: "失败" };
    const turn = new ExternalAgentTurnContent(labels);
    let reads = 0;
    const first = {
      toolCallId: "a",
      title: "search",
      status: "completed",
      get rawOutput() {
        reads++;
        return "result";
      },
    };
    const second = { toolCallId: "b", title: "read", status: "in_progress" };
    turn.appendText("# Start\n");
    turn.updateTool(first);
    turn.appendText("\n");
    assert.isTrue(turn.content.endsWith("</tool-call>\n\n\n"));
    turn.appendText("\n");
    assert.isTrue(turn.content.endsWith("</tool-call>\n\n"));
    turn.updateTool(second);
    const initialReads = reads;
    for (const word of ["A", " B", " C"]) {
      turn.appendText(word);
      assert.isTrue(turn.content.endsWith(word));
    }
    assert.equal(reads, initialReads);
    turn.updateTool({ ...first, title: "Tool", content: "full result" });
    turn.updateTool({ ...second, status: "completed" });
    assert.equal(
      turn.content,
      renderAntigravityContentSegments(
        [
          { kind: "text", text: "# Start\n" },
          { kind: "tool", id: "a", info: { ...first, content: "full result" } },
          { kind: "text", text: "\n\n" },
          { kind: "tool", id: "b", info: { ...second, status: "completed" } },
          { kind: "text", text: "A B C" },
        ],
        labels,
      ),
    );
    assert.equal(turn.answerText, "# Start\n\n\nA B C");
  });

  it("auto-allows read-only Zotero MCP tools but requires approval for write/shell tools", function () {
    const options = [
      { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
      { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
      { optionId: "deny-once", name: "Deny", kind: "reject_once" },
    ];

    assert.isTrue(
      shouldAutoAllowAntigravityPermission({
        sessionId: "s1",
        toolCall: { toolCallId: "1", title: "zotero-papermind/get_pages" },
        options,
      }),
    );
    assert.isTrue(
      shouldAutoAllowAntigravityPermission({
        sessionId: "s1",
        toolCall: {
          toolCallId: "1b",
          title: "Run mcp_zotero-papermind_get_paper_metadata",
        },
        options,
      }),
    );
    assert.isTrue(
      shouldAutoAllowAntigravityPermission({
        sessionId: "s1",
        toolCall: {
          toolCallId: "1c",
          title: "Read CURRENT_PAPER.md",
          kind: "read",
          rawInput: {
            Path: "/Users/xutao/Zotero/paper-chat/antigravity-workspaces/s1/CURRENT_PAPER.md",
          },
        },
        options,
      }),
    );
    assert.isFalse(
      shouldAutoAllowAntigravityPermission({
        sessionId: "s1",
        toolCall: { toolCallId: "2", title: "zotero-papermind/create_note" },
        options,
      }),
    );
    assert.isFalse(
      shouldAutoAllowAntigravityPermission({
        sessionId: "s1",
        toolCall: { toolCallId: "3", title: "run_command", kind: "execute" },
        options,
      }),
    );

    // Different shell commands map to one shared capability policy key.
    assert.equal(
      classifyAntigravityApprovalTarget({
        sessionId: "s1",
        toolCall: {
          toolCallId: "c1",
          title: 'rtk bypass find /Users/xutao/Zotero -name "*MURF*"',
          rawInput: {
            CommandLine: 'rtk bypass find /Users/xutao/Zotero -name "*MURF*"',
          },
        },
        options,
      }).policyToolName,
      "antigravity_terminal",
    );
    assert.equal(
      classifyAntigravityApprovalTarget({
        sessionId: "s1",
        toolCall: {
          toolCallId: "c2",
          title: "ls -la /Users/xutao/Zotero/storage",
          rawInput: { CommandLine: "ls -la /Users/xutao/Zotero/storage" },
        },
        options,
      }).policyToolName,
      "antigravity_terminal",
    );
    assert.equal(
      classifyAntigravityApprovalTarget({
        sessionId: "s1",
        toolCall: {
          toolCallId: "c3",
          title: "Run mcp_zotero-papermind_create_note",
        },
        options,
      }).policyToolName,
      "create_note",
    );

    assert.deepEqual(
      pickAntigravityPermissionOption(
        {
          sessionId: "s1",
          toolCall: { toolCallId: "2", title: "create_note" },
          options,
        },
        "allow",
        "always",
      ),
      { outcome: "selected", optionId: "allow-always" },
    );
    assert.deepEqual(
      pickAntigravityPermissionOption(
        {
          sessionId: "s1",
          toolCall: { toolCallId: "2", title: "create_note" },
          options,
        },
        "deny",
        "once",
      ),
      { outcome: "selected", optionId: "deny-once" },
    );
  });

  it("routes external approvals through ToolPermissionManager and honors abort", async function () {
    const previousZotero = (globalThis as Record<string, unknown>).Zotero;
    (globalThis as Record<string, unknown>).Zotero = {
      Prefs: {
        get: () => "",
        set: () => undefined,
      },
    };
    const manager = new ToolPermissionManager();
    const seenIds: string[] = [];
    const allowObserver = {
      onApprovalRequested: (req: { id: string }) => {
        seenIds.push(req.id);
        manager.resolveApprovalRequest(req.id, {
          verdict: "allow",
          scope: "session",
        });
      },
    };
    manager.addApprovalObserver(allowObserver);

    try {
      const first = await manager.requestExternalApproval(
        {
          toolCall: {
            id: "ext-1",
            type: "function",
            function: { name: "create_note", arguments: "{}" },
          },
          args: {},
          sessionId: "sess-ag",
          assistantMessageId: "msg-1",
        },
        {
          name: "create_note",
          riskLevel: "write",
          mode: "ask",
          description: "Create Zotero note",
        },
      );
      assert.equal(first.verdict, "allow");
      assert.equal(seenIds.length, 1);

      // Session policy should satisfy subsequent calls without re-prompting.
      const second = await manager.requestExternalApproval(
        {
          toolCall: {
            id: "ext-2",
            type: "function",
            function: { name: "create_note", arguments: "{}" },
          },
          args: {},
          sessionId: "sess-ag",
          assistantMessageId: "msg-2",
        },
        {
          name: "create_note",
          riskLevel: "write",
          mode: "ask",
          description: "Create Zotero note",
        },
      );
      assert.equal(second.verdict, "allow");
      assert.equal(seenIds.length, 1);
      manager.removeApprovalObserver(allowObserver);

      // Aborted external approval resolves immediately as denied.
      const abortController = new AbortController();
      const abortObserver = {
        onApprovalRequested: () => {
          abortController.abort();
        },
      };
      manager.addApprovalObserver(abortObserver);
      try {
        const aborted = await manager.requestExternalApproval(
          {
            toolCall: {
              id: "ext-3",
              type: "function",
              function: { name: "run_command", arguments: "{}" },
            },
            args: {},
            sessionId: "sess-ag-2",
            assistantMessageId: "msg-3",
          },
          {
            name: "run_command",
            riskLevel: "high_cost",
            mode: "ask",
            description: "Run shell command",
          },
          abortController.signal,
        );
        assert.equal(aborted.verdict, "deny");
      } finally {
        manager.removeApprovalObserver(abortObserver);
      }
    } finally {
      manager.removeApprovalObserver(allowObserver);
      if (previousZotero === undefined) {
        delete (globalThis as Record<string, unknown>).Zotero;
      } else {
        (globalThis as Record<string, unknown>).Zotero = previousZotero;
      }
    }
  });

  it("resolves authoritative ACP turn usage, context delta fallback, and model stats name", function () {
    // 1. Authoritative prompt usage
    assert.deepEqual(
      resolveAntigravityTurnTokenUsage({
        promptUsage: {
          inputTokens: 1200,
          outputTokens: 350,
          thoughtTokens: 90,
          totalTokens: 1550,
        },
        contextUsedBeforeTurn: 1000,
        contextUsedAfterTurn: 5000,
      }),
      {
        inputTokens: 1200,
        outputTokens: 350,
        reasoningTokens: 90,
        totalTokens: 1550,
      },
    );

    // 2. Context-delta fallback when promptUsage is absent
    assert.deepEqual(
      resolveAntigravityTurnTokenUsage({
        promptUsage: null,
        contextUsedBeforeTurn: 4000,
        contextUsedAfterTurn: 5200,
        estimatedOutputTokens: 250,
        estimatedReasoningTokens: 50,
      }),
      {
        inputTokens: 900,
        outputTokens: 300,
        reasoningTokens: 50,
        totalTokens: 1200,
      },
    );

    // 3. Returns null when aborted before producing any output or context delta
    assert.isNull(
      resolveAntigravityTurnTokenUsage({
        promptUsage: null,
        contextUsedBeforeTurn: 4000,
        contextUsedAfterTurn: 4000,
        estimatedInputTokens: 50,
        estimatedOutputTokens: 0,
        estimatedReasoningTokens: 0,
      }),
    );

    // 4. Stats model label formatting
    assert.equal(
      formatAntigravityStatsModelName("gemini-3.1-pro", [
        { modelId: "gemini-3.1-pro", name: "Gemini 3.1 Pro" },
      ]),
      "Antigravity · Gemini 3.1 Pro",
    );
    assert.equal(formatAntigravityStatsModelName(""), "Antigravity");
  });

  it("maps native ACP plans and tool-call fallbacks into ExecutionPlan lifecycle", function () {
    let plan = createAntigravityExecutionPlan(
      "Explain the inverse warping algorithm in this paper",
      "user-msg-1",
      1000,
    );
    assert.equal(plan.status, "in_progress");
    assert.equal(plan.sourceMessageId, "user-msg-1");
    assert.equal(plan.steps.length, 1);
    assert.equal(plan.activeStepId, "planning");

    // Tool-call fallback before any native ACP plan arrives
    plan = applyAntigravityToolCallToPlan(
      plan,
      {
        toolCallId: "tc-1",
        title: "Run mcp_zotero-papermind_get_pages",
        status: "in_progress",
      },
      { hasNativePlan: false, now: 1100 },
    );
    assert.equal(plan.steps[0].status, "completed");
    assert.equal(plan.steps[1].title, "Read paper evidence");
    assert.equal(plan.steps[1].status, "in_progress");
    assert.equal(plan.activeStepId, "tool:tc-1");

    plan = applyAntigravityToolCallToPlan(
      plan,
      {
        toolCallId: "tc-1",
        title: "Run mcp_zotero-papermind_get_pages",
        status: "completed",
      },
      { hasNativePlan: false, now: 1200 },
    );
    assert.equal(plan.steps[1].status, "completed");
    assert.isUndefined(plan.activeStepId);

    // Native ACP plan replaces fallback steps and takes precedence over later tool calls
    plan = applyAntigravityAcpPlan(
      plan,
      [
        { content: "Read section 3", status: "completed" },
        { content: "Derive equations 15-17", status: "in_progress" },
        { content: "Summarize results", status: "pending" },
      ],
      1300,
    );
    assert.equal(plan.steps.length, 3);
    assert.equal(plan.steps[0].title, "Read section 3");
    assert.equal(plan.steps[0].status, "completed");
    assert.equal(plan.steps[1].status, "in_progress");
    assert.equal(plan.activeStepId, "acp-plan-1");

    const unchanged = applyAntigravityToolCallToPlan(
      plan,
      {
        toolCallId: "tc-2",
        title: "get_annotations",
        status: "in_progress",
      },
      { hasNativePlan: true, now: 1400 },
    );
    assert.strictEqual(unchanged, plan);

    // Finalize completed / failed cleanly
    const completed = finalizeAntigravityExecutionPlan(plan, "completed", 1500);
    assert.equal(completed.status, "completed");
    assert.equal(completed.steps[1].status, "completed");
    assert.isUndefined(completed.activeStepId);

    const failed = finalizeAntigravityExecutionPlan(plan, "failed", 1500);
    assert.equal(failed.status, "failed");
    assert.equal(failed.steps[1].status, "failed");
    assert.isUndefined(failed.activeStepId);
  });
});

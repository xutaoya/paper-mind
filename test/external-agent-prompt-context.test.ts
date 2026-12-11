import { assert } from "chai";
import {
  buildExternalAgentHistoryFingerprints,
  buildExternalAgentPromptText,
  extractExternalAgentHistory,
  formatExternalAgentHistoryBlock,
  formatExternalAgentQuotedMessagesBlock,
  planExternalAgentHistorySync,
  stripInternalAssistantMarkup,
} from "../src/modules/antigravity/ExternalAgentPromptContext.ts";
import type { ChatMessage, QuotedMessageRef } from "../src/types/chat.ts";

describe("ExternalAgentPromptContext", function () {
  it("strips internal tool-call, evidence-ref, and source-group wrapper tags while preserving text", function () {
    const raw = [
      '<tool-call status="completed"><tool-name>get_pages</tool-name><tool-status>Done</tool-status><tool-result>huge payload</tool-result></tool-call>',
      '这是核心推导公式<evidence-ref id="ev-1" />。',
      '<source-group label="MURF" type="paper" key="ABC" page="4">关键结论（第 4 页）</source-group>',
    ].join("\n\n");

    const cleaned = stripInternalAssistantMarkup(raw);
    assert.notInclude(cleaned, "<tool-call");
    assert.notInclude(cleaned, "huge payload");
    assert.notInclude(cleaned, "<evidence-ref");
    assert.notInclude(cleaned, "<source-group");
    assert.include(cleaned, "这是核心推导公式。");
    assert.include(cleaned, "关键结论（第 4 页）");
  });

  it("plans full seed on first external turn, zero overhead on consecutive same-mode turns, delta on cross-mode ping-pong, and reset on edits", function () {
    const messages: ChatMessage[] = [
      { id: "u1", role: "user", content: "先总结论文", timestamp: 1 },
      {
        id: "a1",
        role: "assistant",
        content: "精确逆形变场的数学推导与求解...",
        timestamp: 2,
      },
      {
        id: "sys1",
        role: "assistant",
        content: "System notice",
        timestamp: 3,
        isSystemNotice: true,
      },
    ];

    const h1 = extractExternalAgentHistory(messages);
    assert.equal(h1.length, 2);

    // 1. Fresh external thread after switching from another mode -> inject full history
    const firstPlan = planExternalAgentHistorySync(undefined, h1);
    assert.isFalse(firstPlan.resetSession);
    assert.isFalse(firstPlan.isDelta);
    assert.deepEqual(
      firstPlan.messagesToInject.map((m) => m.id),
      ["u1", "a1"],
    );

    // 2. Consecutive turn in the same external mode -> zero re-injection
    const synced1 = buildExternalAgentHistoryFingerprints(h1);
    const sameModePlan = planExternalAgentHistorySync(synced1, h1);
    assert.isFalse(sameModePlan.resetSession);
    assert.isFalse(sameModePlan.isDelta);
    assert.equal(sameModePlan.messagesToInject.length, 0);

    // 3. Ping-pong: user ran a turn in another mode and came back -> delta only
    const messagesWithOtherModeTurn: ChatMessage[] = [
      ...messages,
      { id: "u2", role: "user", content: "其他模式的提问", timestamp: 4 },
      { id: "a2", role: "assistant", content: "其他模式的回答", timestamp: 5 },
    ];
    const h2 = extractExternalAgentHistory(messagesWithOtherModeTurn);
    const deltaPlan = planExternalAgentHistorySync(synced1, h2);
    assert.isFalse(deltaPlan.resetSession);
    assert.isTrue(deltaPlan.isDelta);
    assert.deepEqual(
      deltaPlan.messagesToInject.map((m) => m.id),
      ["u2", "a2"],
    );

    // 4. User edited earlier message -> reset external thread and re-seed
    const editedMessages: ChatMessage[] = [
      {
        id: "u1",
        role: "user",
        content: "改写后的提问",
        timestamp: 1,
        editedAt: 10,
      },
      {
        id: "a1",
        role: "assistant",
        content: "新的回答",
        timestamp: 11,
      },
    ];
    const hEdited = extractExternalAgentHistory(editedMessages);
    const resetPlan = planExternalAgentHistorySync(synced1, hEdited);
    assert.isTrue(resetPlan.resetSession);
    assert.isFalse(resetPlan.isDelta);
    assert.deepEqual(
      resetPlan.messagesToInject.map((m) => m.id),
      ["u1", "a1"],
    );
  });

  it("includes quoted replies and history cleanly in buildExternalAgentPromptText", function () {
    const history = extractExternalAgentHistory([
      { id: "u1", role: "user", content: "解释一下形变场", timestamp: 1 },
      {
        id: "a1",
        role: "assistant",
        content:
          '<tool-call status="completed"><tool-name>get_pages</tool-name><tool-status>Done</tool-status></tool-call>精确逆形变场的数学推导与求解（General Formulation）...',
        timestamp: 2,
      },
    ]);
    const quotes: QuotedMessageRef[] = [
      {
        sessionId: "s1",
        messageId: "a1",
        role: "assistant",
        preview: "精确逆形变场的数学推导与求解（Gene...",
        contentSnapshot:
          "精确逆形变场的数学推导与求解（General Formulation）：给定前向位移场 u(x)...",
        timestamp: 2,
      },
    ];

    const prompt = buildExternalAgentPromptText({
      activePaperHeader:
        '[Active Zotero Paper: "MURF" | itemKey=K1 | libraryID=1]',
      historyMessages: history,
      historyIsDelta: false,
      quotedMessages: quotes,
      content: "这一部分给我通俗易懂的解释一下",
    });

    assert.include(prompt, '[Active Zotero Paper: "MURF"');
    assert.include(prompt, "[Prior conversation in this PaperMind session");
    assert.include(prompt, "解释一下形变场");
    assert.include(prompt, "[Quoted prior assistant replies");
    assert.include(prompt, "给定前向位移场 u(x)");
    assert.include(prompt, "这一部分给我通俗易懂的解释一下");
    assert.notInclude(prompt, "<tool-call");

    const deltaBlock = formatExternalAgentHistoryBlock(history, true);
    assert.include(deltaBlock, "from another mode");

    const emptyQuoteBlock = formatExternalAgentQuotedMessagesBlock(undefined);
    assert.equal(emptyQuoteBlock, "");
  });
});

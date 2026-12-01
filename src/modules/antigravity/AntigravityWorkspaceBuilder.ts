import { getDataPath } from "../../utils/common";

const WORKSPACES_ROOT = "antigravity-workspaces";

function sanitizeSessionDirName(sessionId: string): string {
  const cleaned = sessionId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
  return cleaned || "default";
}

export interface PaperWorkspaceSnapshotInput {
  sessionId: string;
  item?: Zotero.Item | null;
  mcpEnabled: boolean;
}

function buildPaperContextMarkdown(
  item: Zotero.Item | null | undefined,
  mcpEnabled: boolean,
): string {
  const lines: string[] = [
    "# PaperMind Zotero Session Workspace",
    "",
    "This is an isolated scratch workspace for a PaperMind Zotero chat session.",
    "",
  ];

  if (mcpEnabled) {
    lines.push(
      "## Connected Zotero MCP Tools (`zotero-papermind`)",
      "- You have live read/note access to the user's Zotero library via the `zotero-papermind` MCP server.",
      "- For the active paper, prefer structured tools: `get_paper_metadata`, `get_outline`, `list_sections`, `get_paper_section`, `get_pages`, `search_paper_content`, `get_annotations`, `get_pdf_selection`.",
      "- For cross-library queries and notes: `search_items`, `search_fulltext`, `get_collections`, `get_item_notes`, `create_note`, `append_to_note`.",
      "",
    );
  }

  if (item && item.id !== 0) {
    let title = "";
    let abstractNote = "";
    let date = "";
    let creatorsText = "";
    try {
      title = String(item.getField("title") || item.getDisplayTitle?.() || "");
      abstractNote = String(item.getField("abstractNote") || "");
      date = String(item.getField("date") || "");
      const creators = item.getCreators?.() || [];
      creatorsText = creators
        .map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ").trim())
        .filter(Boolean)
        .join(", ");
    } catch {
      // Ignore unavailable Zotero fields.
    }

    lines.push("## Currently Focused Zotero Paper");
    lines.push(`- **Title**: ${title || "(Untitled)"}`);
    lines.push(`- **Item Key**: \`${item.key}\``);
    lines.push(
      `- **Library ID**: \`${Number.isSafeInteger(item.libraryID) ? item.libraryID : Zotero.Libraries.userLibraryID}\``,
    );
    if (creatorsText) lines.push(`- **Authors**: ${creatorsText}`);
    if (date) lines.push(`- **Date**: ${date}`);
    if (abstractNote.trim()) {
      lines.push("", "### Abstract", "", abstractNote.trim());
    }
    lines.push("");
  } else {
    lines.push(
      "## Currently Focused Zotero Paper",
      "- No single paper is locked; use Zotero library search tools if the user asks about their library.",
      "",
    );
  }

  return lines.join("\n");
}

export async function prepareAntigravityWorkspace(
  input: PaperWorkspaceSnapshotInput,
): Promise<string> {
  const dirName = sanitizeSessionDirName(input.sessionId);
  const workspaceDir = getDataPath(WORKSPACES_ROOT, dirName);
  await IOUtils.makeDirectory(workspaceDir, {
    createAncestors: true,
    ignoreExisting: true,
  });

  const contextPath = PathUtils.join(workspaceDir, "CURRENT_PAPER.md");
  const markdown = buildPaperContextMarkdown(input.item, input.mcpEnabled);
  await IOUtils.writeUTF8(contextPath, markdown);

  return workspaceDir;
}

export async function removeAntigravityWorkspace(
  sessionId: string,
): Promise<void> {
  try {
    const dirName = sanitizeSessionDirName(sessionId);
    const workspaceDir = getDataPath(WORKSPACES_ROOT, dirName);
    if (await IOUtils.exists(workspaceDir)) {
      await IOUtils.remove(workspaceDir, { recursive: true });
    }
  } catch {
    // Ignore cleanup failures.
  }
}

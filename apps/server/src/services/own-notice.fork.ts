import type { InboxItem } from "@codeden/contracts";

/** An inbox message of the fork's own that belongs to no project or session. */
export function ownNotice(
  message: Pick<InboxItem, "id" | "title" | "body">,
  at = new Date().toISOString(),
): InboxItem {
  return {
    ...message,
    kind: "message",
    status: "open",
    priority: "high",
    notify: "failure",
    projectId: null,
    sessionId: null,
    threadId: null,
    itemId: null,
    requestId: null,
    issue: null,
    pr: null,
    automationRunId: null,
    createdAt: at,
    updatedAt: at,
    resolvedAt: null,
    resolution: null,
  };
}

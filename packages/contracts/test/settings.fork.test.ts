// Fork: settings that decide where a phone's messages go and which projects lift the permissions.
import { describe, expect, it } from "vitest";
import { Settings } from "../src/index";

const parse = (value: unknown) =>
  Settings.parse(JSON.parse(JSON.stringify(Settings.parse(value)))) as Settings;

describe("fork settings", () => {
  it("round-trips phone notifications and refuses addresses and topics that aren't plain", () => {
    const phone = { enabled: true, service: "gotify", gotifyServer: "http://192.168.1.5:8080" };
    expect(parse({ notifications: { phone } }).notifications.phone).toMatchObject(phone);
    // Saved before Gotify was offered.
    const ntfy = { enabled: true, server: "https://ntfy.example.com", topic: "codeden-abc_123" };
    expect(parse({ notifications: { phone: ntfy } }).notifications.phone).toMatchObject({
      ...ntfy,
      service: "ntfy",
    });
    for (const bad of [
      { server: "file:///etc/passwd" },
      { server: "https://user:pass@ntfy.sh" },
      { server: "https://ntfy.sh/my-topic" },
      { gotifyServer: "https://push.example.com/message?token=x" },
      { gotifyServer: "ftp://push.example.com" },
      { openUrl: "javascript:alert(1)" },
      { topic: "../v1/account" },
      { topic: "a\r\nX-Evil: 1" },
      { topic: "" },
    ]) {
      expect(Settings.safeParse({ notifications: { phone: bad } }).success).toBe(false);
    }
  });

  it("lets agents run Unrestricted in no project unless its id is listed", () => {
    expect(parse({ autonomy: { default: "full" } }).autonomy).toEqual({
      default: "full",
      agentsUnrestrictedProjects: [],
    });
    const autonomy = { agentsUnrestrictedProjects: ["p1", "p2"] };
    expect(parse({ autonomy }).autonomy).toMatchObject(autonomy);
    expect(Settings.safeParse({ autonomy: { agentsUnrestrictedProjects: [""] } }).success).toBe(
      false,
    );
  });
});

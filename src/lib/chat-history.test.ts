import { beforeEach, describe, expect, it, vi } from "vitest";

const { api, merge } = vi.hoisted(() => ({ api: vi.fn(), merge: vi.fn() }));
vi.mock("./api", () => ({ api }));
vi.mock("./session-role", () => ({ currentSession: async () => ({ actor: { role: "OWNER" }, workspace: { presetKey: "p" } }) }));
vi.mock("./workspace-store", () => ({ actions: { mergeServerChat: merge } }));
import { loadChatHistory } from "./chat-history";

beforeEach(() => vi.clearAllMocks());

describe("loadChatHistory", () => {
  it.each(["answers", "fails"])("a load overtaken by a newer one changes nothing and waits for it, also when it %s", async (how) => {
    const answers: { ok: (v: unknown) => void; no: (e: Error) => void }[] = [];
    api.mockImplementation(() => new Promise((ok, no) => answers.push({ ok, no })));
    let firstDone = false;
    const first = loadChatHistory().then(() => (firstDone = true));
    const second = loadChatHistory();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    if (how === "answers") answers[0].ok({ items: ["old"] });
    else answers[0].no(new Error("x"));
    await new Promise((r) => setTimeout(r, 5));
    expect([firstDone, merge.mock.calls]).toEqual([false, []]);
    answers[1].ok({ items: ["new"] });
    await Promise.all([first, second]);
    expect(merge.mock.calls).toEqual([["p", ["new"]]]);
  });

  it("reports the failure of the newest load", async () => {
    api.mockRejectedValue(new Error("mati"));
    await expect(loadChatHistory()).rejects.toThrow("mati");
  });
});

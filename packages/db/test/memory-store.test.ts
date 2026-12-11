import { describe, expect, test } from "bun:test";
import { hashApiToken, MemoryError } from "@cortex/kernel";
import { InMemoryStore } from "../src/memory-store";
import { PREVIEW_IDS, PREVIEW_TOKENS } from "../src/seed";
import { storeContract } from "./contract";
import { adminContext, installContext, memoryHarness } from "./harness";

describe("InMemoryStore", () => storeContract(memoryHarness));

describe("InMemoryStore preview dataset", () => {
  const admin = adminContext();

  test("seeds six harnesses, three projects, reviews, a contested conflict, cards and a suppression ledger", async () => {
    const store = new InMemoryStore();
    const tokens = await store.listTokens(admin);
    expect(tokens.map((t) => t.agent_kind).sort()).toEqual(["antigravity", "claude-code", "codex", "cursor", "gemini-cli", "opencode"]);
    const projects = await store.listProjects(admin);
    expect(projects.map((p) => p.slug).sort()).toEqual(["cortex-mcp", "nexus-gateway", "obsidian-bridge"]);
    expect(projects.find((p) => p.slug === "obsidian-bridge")?.isolated).toBe(true);
    expect(await store.listReviews(admin, "open")).toHaveLength(2);
    const conflicts = await store.listConflicts(admin, "open");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.memory_a.content).toContain("ECS Fargate");
    const cards = await store.listMentalModels(admin);
    expect(cards.map((c) => c.card_type).sort()).toEqual(["project_brief", "user_profile"]);
    const audit = await store.listSuppressions(admin);
    expect(audit.deletion_generation).toBe(2);
    expect(audit.items).toHaveLength(2);
    expect(audit.ledger).toHaveLength(2);
    const overview = await store.getOverview(admin);
    expect(overview.counts).toMatchObject({ pending_review: 2, conflicts: 1, forgotten: 2, active_tokens: 6, mental_models: 2 });
    expect(overview.counts.dormant).toBeGreaterThanOrEqual(1);
    expect(overview.budget.today_usd).toBeGreaterThan(0);
    const graph = await store.getGraph(admin);
    expect(graph.nodes.length).toBeGreaterThanOrEqual(10);
    expect(graph.edges.length).toBeGreaterThanOrEqual(10);
    const superseded = (await store.listMemories(admin, { status: "superseded" })).items;
    expect(superseded).toHaveLength(1);
    const history = await store.getMemoryDetail(admin, superseded[0]!.id);
    expect(history.versions.map((v) => v.version)).toEqual([1, 2]);
    expect((await store.replaySuppressions(admin)).re_suppressed_count).toBe(0);
  });

  test("preview tokens authenticate and the codex handoff appears in its briefing", async () => {
    const store = new InMemoryStore();
    const auth = await store.authenticateInstall(hashApiToken(PREVIEW_TOKENS.codex));
    expect(auth).toMatchObject({ status: "active", install: { id: PREVIEW_IDS.installs.codex, agent_kind: "codex" } });
    const briefing = await store.contextBriefing(installContext(auth!.install, "personal"), {
      project: "cortex-mcp",
      workspace: "personal",
      client_session_ref: "codex-preview",
      task: "suppression replay restore tests",
    });
    expect(briefing.project).toMatchObject({ id: PREVIEW_IDS.projects.cortex, resolved_by: "cortex_json" });
    expect(briefing.open_loops.map((l) => l.handoff_to)).toContain("codex");
    expect(briefing.briefing).toContain("<memory-records>");
    expect(briefing.briefing).toContain("Bun");
  });

  test("a failed transaction leaves no partial writes behind", async () => {
    const store = new InMemoryStore({ seed: false });
    const before = store.state().memories.size;
    const err = await store
      .createHumanMemory(admin, {
        content: "Partial write probe",
        context: "Human memory for a project that does not exist",
        scope: "project",
        tier: "semantic",
        kind: "fact",
        project_id: "00000000-0000-4000-8000-00000000dead",
        importance: 5,
        pinned: false,
        is_user_rule: false,
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MemoryError);
    expect((err as MemoryError).status).toBe(404);
    expect(store.state().memories.size).toBe(before);
  });
});

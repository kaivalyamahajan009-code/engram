import { afterAll, beforeAll, expect, test } from "bun:test";
import { hashApiToken, MemoryError } from "@cortex/kernel";
import type { AccessContext, MemorySaveInput, SaveMemoryItem } from "@cortex/kernel";
import type { Harness } from "./harness";
import { TENANT } from "./harness";

const item = (overrides: Partial<SaveMemoryItem> = {}): SaveMemoryItem => ({
  content: "The blue service stores durable state in PostgreSQL 17 with pgvector",
  context: "Architecture decision for the blue service storage layer",
  kind: "decision",
  ...overrides,
});
const saveInput = (client_op_id: string, ...items: SaveMemoryItem[]): MemorySaveInput => ({ client_op_id, items });
const status = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MemoryError) return error.status;
    throw error;
  }
  return 200;
};
const recentIds = async (h: Harness, ctx: AccessContext) =>
  (await h.store.recall(ctx, { mode: "recent", limit: 50, max_tokens: 4000 })).items.map((i) => i.id);
const pause = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));
const vector = (seed: number) => Array.from({ length: 1024 }, (_, i) => Math.sin(seed * (i + 1)));

export function storeContract(setup: () => Promise<Harness>) {
  let h: Harness;
  beforeAll(async () => {
    h = await setup();
  }, 120_000);
  afterAll(async () => {
    await h?.close();
  });

  test("save -> recall roundtrip across lookup, recent and bi-temporal history", async () => {
    const a = await h.agent();
    const saved = await h.store.save(a.ctx, saveInput(h.unique("op"), item()));
    const id = saved.results[0]!.id!;
    expect(saved.results[0]).toMatchObject({ status: "active", version: 1 });

    const lookup = await h.store.recall(a.ctx, { query: "which database stores durable state for the blue service" });
    expect(lookup.abstained).toBe(false);
    expect(lookup.items.map((i) => i.id)).toContain(id);
    expect((await h.store.recall(a.ctx, { query: "quantum chromodynamics lattice gauge" })).abstained).toBe(true);

    // recent works with zero lexical overlap and without any embeddings.
    const recent = await h.store.recall(a.ctx, { mode: "recent", query: "zebra unicorn nebula" });
    expect(recent.abstained).toBe(false);
    expect(recent.items[0]!.id).toBe(id);

    const before = new Date(h.clock.now()).toISOString();
    await pause();
    const replaced = await h.store.save(
      a.ctx,
      saveInput(h.unique("op"), item({ content: "The blue service now stores durable state in CockroachDB clusters", supersedes_id: id, expected_version: 1 })),
    );
    const newId = replaced.results[0]!.id!;
    expect(replaced.results[0]!.status).toBe("active");

    const past = await h.store.recall(a.ctx, { mode: "history", as_of: before, limit: 20 });
    const pastIds = past.items.map((i) => i.id);
    expect(pastIds).toContain(id);
    expect(pastIds).not.toContain(newId);
    expect(past.items.find((i) => i.id === id)!.content).toContain("PostgreSQL 17");

    const current = await h.store.recall(a.ctx, { query: "blue service durable state storage" });
    expect(current.items.map((i) => i.id)).toContain(newId);
    expect(current.items.map((i) => i.id)).not.toContain(id);

    const knownAt = new Date(h.clock.now()).toISOString();
    await pause();
    const corrected = await h.store.revise(a.ctx, {
      id: newId,
      action: "correct",
      new_content: "The blue service now stores durable state in CockroachDB 24 clusters",
      reason: "Version detail",
    });
    expect(corrected.status).toBe("active");
    const known = await h.store.recall(a.ctx, { mode: "history", known_at: knownAt, limit: 20 });
    expect(known.items.find((i) => i.id === newId)!.content).toBe("The blue service now stores durable state in CockroachDB clusters");
    const detail = await h.store.getMemoryDetail(h.admin, newId);
    expect(detail.versions.map((v) => v.content)).toEqual([
      "The blue service now stores durable state in CockroachDB clusters",
      "The blue service now stores durable state in CockroachDB 24 clusters",
    ]);
  });

  test("project, workspace and isolated-project scope boundaries", async () => {
    const a = await h.agent({ workspaces: ["default", "lab"] });
    const project = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "Red pipeline deploys from the release branch only" })));
    const projectId = project.results[0]!.id!;
    expect(await recentIds(h, a.ctx)).toContain(projectId);

    const otherProject = await h.agent();
    expect(await recentIds(h, otherProject.ctx)).not.toContain(projectId);
    const otherWorkspace = await h.agent({ workspace: "lab", workspaces: ["default", "lab"] });
    expect(await recentIds(h, otherWorkspace.ctx)).not.toContain(projectId);
    expect(await recentIds(h, { ...a.ctx, tenantId: "00000000-0000-4000-8000-0000000000ff" }).catch(() => [])).not.toContain(projectId);

    const shared = await h.store.createHumanMemory(h.admin, {
      content: `Workspace convention ${h.unique()}: every service exposes /healthz`,
      context: "Human-entered workspace engineering convention",
      scope: "workspace",
      tier: "procedural",
      kind: "procedure",
      workspace: "default",
      importance: 7,
      pinned: false,
      is_user_rule: false,
    });
    const global = await h.store.createHumanMemory(h.admin, {
      content: `Global rule ${h.unique()}: prefer explicit error types over strings`,
      context: "Human-entered global coding preference",
      scope: "global",
      tier: "semantic",
      kind: "preference",
      workspace: "default",
      importance: 8,
      pinned: true,
      is_user_rule: true,
    });
    expect(await recentIds(h, otherProject.ctx)).toEqual(expect.arrayContaining([shared.id, global.id]));

    const remote = `github.com/acme/${h.unique("isolated")}`;
    const isolatedProject = await h.store.createProject(h.admin, { name: h.unique("Vault"), workspace: "default", git_remote: remote, isolated: true });
    const isolated = await h.agent({ remote });
    expect(isolated.briefing.project.id).toBe(isolatedProject.id);
    expect(isolated.briefing.project_isolated).toBe(true);
    const visible = await recentIds(h, isolated.ctx);
    expect(visible).toContain(global.id);
    expect(visible).not.toContain(shared.id);
    const upward = await h.store.save(isolated.ctx, saveInput(h.unique("op"), item({ content: "Isolated note about vault exports", scope_hint: "workspace" })));
    expect(upward.results[0]).toMatchObject({ status: "rejected", reason: "Scope exceeds write authority" });
    const local = await h.store.save(isolated.ctx, saveInput(h.unique("op"), item({ content: "Vault exports run as orphan commits" })));
    expect(local.results[0]!.status).toBe("active");
    expect(await recentIds(h, otherProject.ctx)).not.toContain(local.results[0]!.id);
  });

  test("pending_review is visible only in its originating session and to the human admin", async () => {
    const a = await h.agent();
    const saved = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "All services emit structured JSON logs", scope_hint: "workspace" })));
    const id = saved.results[0]!.id!;
    expect(saved.results[0]).toMatchObject({ status: "pending_review", reason: "Shared scope requires review" });
    expect(await recentIds(h, a.ctx)).toContain(id);
    expect(await recentIds(h, await a.session(h.unique("other-session")))).not.toContain(id);
    const peer = await h.agent({ project: a.briefing.project.slug });
    expect(await recentIds(h, peer.ctx)).not.toContain(id);
    expect((await h.store.listReviews(h.admin, "open")).map((r) => r.memory_id)).toContain(id);
    expect((await h.store.listMemories(h.admin, { status: "pending_review" })).items.map((m) => m.id)).toContain(id);
  });

  test("expected_version conflicts return 409 and client_op_id is idempotent", async () => {
    const a = await h.agent();
    const op = h.unique("op");
    const first = await h.store.save(a.ctx, saveInput(op, item({ content: "Green service caches sessions in Redis" })));
    expect(await h.store.save(a.ctx, saveInput(op, item({ content: "Green service caches sessions in Redis" })))).toEqual(first);
    expect(await status(h.store.save(a.ctx, saveInput(op, item({ content: "A different decision entirely" }))))).toBe(409);
    const other = await h.agent();
    expect(await status(h.store.save(other.ctx, saveInput(op, item({ content: "Green service caches sessions in Redis" }))))).toBe(409);

    const id = first.results[0]!.id!;
    const patched = await h.store.patchMemory(h.admin, id, { importance: 8, expected_version: 1 });
    expect(patched.version).toBe(2);
    expect(await status(h.store.patchMemory(h.admin, id, { content: "Stale edit", expected_version: 1 }))).toBe(409);
    expect(await status(h.store.revise(a.ctx, { id, action: "correct", new_content: "Stale correction", expected_version: 1, reason: "stale" }))).toBe(409);
    const stale = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "Green service caches in Valkey", supersedes_id: id, expected_version: 1 })));
    expect(stale.results[0]).toMatchObject({ status: "rejected", reason: "Version conflict" });
  });

  test("forget tombstones, suppresses exact and near duplicates, leaves recall and fences stale workers", async () => {
    const a = await h.agent();
    const content = `Customer ${h.unique()} billing export runs nightly at 02:00 UTC from the finance replica`;
    const saved = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content, context: "Operational schedule for billing exports" })));
    const keep = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "Finance replica lag alarms page the data team", context: "Operational alerting for billing" })));
    const id = saved.results[0]!.id!;
    const keepId = keep.results[0]!.id!;
    const pending = await h.store.listMemoriesNeedingEmbedding(TENANT, 500);
    const generation = pending.find((c) => c.id === keepId)!.deletion_generation;

    const receipt = await h.store.forget(a.ctx, [id], "User asked to erase the export schedule");
    expect(receipt).toMatchObject({ deleted_ids: [id], deleted_count: 1, suppressions_created: 2, sources_purged: true });
    expect(receipt.deletion_generation).toBeGreaterThan(generation);
    expect(await h.store.getDeletionGeneration(TENANT)).toBe(receipt.deletion_generation);

    expect(await recentIds(h, a.ctx)).not.toContain(id);
    expect((await h.store.recall(a.ctx, { mode: "history", as_of: new Date(h.clock.now()).toISOString(), limit: 50 })).items.map((i) => i.id)).not.toContain(id);
    expect((await h.store.recall(a.ctx, { query: "billing export nightly finance replica" })).items.map((i) => i.id)).not.toContain(id);

    const again = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content, context: "Operational schedule for billing exports" })));
    expect(again.results[0]).toMatchObject({ status: "rejected", reason: "Content is suppressed" });
    const near = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: content + " every day", context: "Operational schedule for billing exports" })));
    expect(near.results[0]).toMatchObject({ status: "rejected", reason: "Content is suppressed" });
    const elsewhere = await h.agent();
    const unrelated = await h.store.save(elsewhere.ctx, saveInput(h.unique("op"), item({ content, context: "Operational schedule for billing exports" })));
    expect(unrelated.results[0]!.status).toBe("active");

    expect(await status(h.store.saveMemoryEmbedding(TENANT, keepId, vector(1), generation))).toBe(409);
    await h.store.saveMemoryEmbedding(TENANT, keepId, vector(1), receipt.deletion_generation);
    expect((await h.store.listMemoriesNeedingEmbedding(TENANT, 500)).map((c) => c.id)).not.toContain(keepId);
    const dense = await h.store.recall(a.ctx, { query: "pager alarms for replica lag" }, { queryEmbedding: vector(1) });
    expect(dense.items[0]!.id).toBe(keepId);

    const detail = await h.store.getMemoryDetail(h.admin, id);
    expect(detail.memory).toMatchObject({ status: "forgotten", content: "[forgotten]" });
    expect(detail.versions.length).toBeGreaterThanOrEqual(2);
    expect(detail.versions.every((v) => v.content === "[erased]")).toBe(true);
    expect(await status(h.store.forget(a.ctx, [id], "again"))).toBe(404);
    expect(await status(h.store.forget(h.admin, [id], "again"))).toBe(410);

    const preview = await h.store.previewForget(h.admin, { query: "replica lag alarms" });
    expect(preview.candidates.map((c) => c.id)).toContain(keepId);
    const adminReceipt = await h.store.forget(h.admin, [keepId], "Dashboard erasure", { purgeSources: false });
    expect(adminReceipt).toMatchObject({ deleted_ids: [keepId], sources_purged: false });
    expect(adminReceipt.deletion_generation).toBeGreaterThan(receipt.deletion_generation);

    const audit = await h.store.listSuppressions(h.admin);
    expect(audit.deletion_generation).toBe(adminReceipt.deletion_generation);
    expect(audit.ledger.find((l) => l.id === adminReceipt.receipt_id)).toMatchObject({ actor: "admin", sources_purged: false });
    expect(audit.ledger.find((l) => l.id === receipt.receipt_id)).toMatchObject({ deleted_count: 1, sources_purged: true });
    const replay = await h.store.replaySuppressions(h.admin);
    expect(replay.ok).toBe(true);
  });

  test("review and conflict resolutions log training_telemetry preference pairs", async () => {
    const before = (await h.store.getSettings(h.admin)).telemetry_count;
    const a = await h.agent();
    const proposal = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "Every service ships an OpenAPI document", scope_hint: "workspace", kind: "procedure" })));
    const review = (await h.store.listReviews(h.admin, "open")).find((r) => r.memory_id === proposal.results[0]!.id)!;
    expect(review).toMatchObject({ from_scope: "session", target_scope: "workspace", agent_kind: "codex" });
    const resolved = await h.store.resolveReview(h.admin, review.id, { decision: "approve", note: "Matches the platform standard" });
    expect(resolved).toMatchObject({ state: "resolved", decision: "approve", resolution_note: "Matches the platform standard" });
    const approved = await h.store.getMemoryDetail(h.admin, review.memory_id);
    expect(approved.memory).toMatchObject({ status: "active", scope: "workspace", trust: "user_stated_verified" });
    expect((await h.store.getSettings(h.admin)).telemetry_count).toBe(before + 1);

    const slot = { subject: `orders-${h.unique()}`, attribute: "queue" };
    const first = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ ...slot, kind: "fact", content: "Orders are queued in SQS" })));
    const peer = await h.agent({ project: a.briefing.project.slug });
    const second = await h.store.save(peer.ctx, saveInput(h.unique("op"), item({ ...slot, kind: "fact", content: "Orders are queued in Kafka" })));
    expect(second.results[0]).toMatchObject({ status: "pending_review", conflicts: [first.results[0]!.id] });
    const conflict = (await h.store.listConflicts(h.admin, "open")).find((c) => c.memory_b_id === second.results[0]!.id)!;
    expect(conflict.memory_a.content).toBe("Orders are queued in SQS");
    const outcome = await h.store.resolveConflict(h.admin, conflict.id, { action: "keep_b", note: "Migrated to Kafka" });
    expect(outcome).toMatchObject({ state: "resolved", resolution_action: "keep_b", resolution_note: "Migrated to Kafka" });
    expect(outcome.memory_a.status).toBe("superseded");
    expect(outcome.memory_b.status).toBe("active");
    expect((await h.store.getSettings(h.admin)).telemetry_count).toBe(before + 2);
  });

  test("revoked tokens fail authentication while quarantined installs may read but not write", async () => {
    const a = await h.agent();
    const hash = hashApiToken(a.token);
    const saved = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "Quarantine candidate note about cron jobs" })));
    expect((await h.store.authenticateInstall(hash))?.status).toBe("active");

    const quarantined = await h.store.quarantineToken(h.admin, a.installId);
    expect(quarantined.record.status).toBe("quarantined");
    expect(quarantined.quarantined_count).toBe(1);
    const auth = await h.store.authenticateInstall(hash);
    expect(auth?.status).toBe("quarantined");
    expect(auth?.install.quarantined_at).not.toBeNull();
    expect(await status(h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "Write after quarantine" }))))).toBe(403);
    expect(await recentIds(h, a.ctx)).not.toContain(saved.results[0]!.id);

    const revoked = await h.store.revokeToken(h.admin, a.installId, false);
    expect(revoked.record.status).toBe("quarantined");
    expect(await h.store.authenticateInstall(hash)).toBeNull();
    expect(await h.store.authenticateInstall("f".repeat(64))).toBeNull();
    expect(await h.store.authenticateInstall("not-a-digest")).toBeNull();
    const tokens = await h.store.listTokens(h.admin);
    expect(tokens.find((t) => t.id === a.installId)).toMatchObject({ token_prefix: a.token.slice(0, 12), write_count: 1 });
  });

  test("passive recall earns no reinforcement; used_ids reinforce with a 6h cooldown; wrong_ids penalize and open review", async () => {
    const a = await h.agent();
    const used = (await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "Feature flags live in LaunchDarkly" })))).results[0]!.id!;
    const wrong = (await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "Feature flags are evaluated at build time" })))).results[0]!.id!;
    const initial = (await h.store.getMemoryDetail(h.admin, used)).memory;
    for (let i = 0; i < 3; i++) await h.store.recall(a.ctx, { query: "where do feature flags live" });
    expect((await h.store.getMemoryDetail(h.admin, used)).memory).toMatchObject({
      fsrs_stability_days: initial.fsrs_stability_days,
      version: initial.version,
    });

    const wrap = async (extra: object) =>
      h.store.wrap(a.ctx, { client_op_id: h.unique("wrap"), summary: `Worked on flags ${h.unique()}`, ...extra });
    expect((await wrap({ used_ids: [used] })).reinforced_count).toBe(1);
    const reinforced = (await h.store.getMemoryDetail(h.admin, used)).memory;
    expect(reinforced.fsrs_stability_days).toBeGreaterThan(initial.fsrs_stability_days);
    expect(reinforced.version).toBe(initial.version);
    expect((await wrap({ used_ids: [used] })).reinforced_count).toBe(0);
    h.clock.offset += 7 * 3_600_000;
    try {
      expect((await wrap({ used_ids: [used] })).reinforced_count).toBe(1);
    } finally {
      h.clock.offset -= 7 * 3_600_000;
    }

    const flagged = await wrap({ wrong_ids: [wrong], next_steps: ["Move flag evaluation to runtime"], handoff_to: "claude-code" });
    expect(flagged).toMatchObject({ flagged_wrong_count: 1, open_loops_created: 1 });
    expect((await h.store.listReviews(h.admin, "open")).map((r) => r.memory_id)).toContain(wrong);
    const penalized = await h.store.getMemoryDetail(h.admin, wrong);
    expect(penalized.memory.confidence).toBeLessThan(initial.confidence);
    const handoff = await h.agent({ agent: "claude-code", project: a.briefing.project.slug });
    expect(handoff.briefing.open_loops.map((l) => l.handoff_to)).toContain("claude-code");
  });

  test("projects resolve by .cortex.json slug, git remote HMAC and root commit, never by folder name", async () => {
    const a = await h.agent();
    const repo = h.unique("widget");
    const root = "a".repeat(8) + h.unique().replace(/[^0-9a-f]/g, "").padEnd(32, "0").slice(0, 32);
    const created = await h.store.resolveProject(a.base, { git_remote: `https://github.com/Acme/${repo}.git`, git_root_commit: root });
    expect(created).toMatchObject({ resolved_by: "created", created: true });
    expect(created.project.slug).toBe(repo);
    expect(created.project.project_key).toMatch(/^git:[0-9a-f]{16}$/);
    const byRemote = await h.store.resolveProject(a.base, { git_remote: `git@github.com:acme/${repo}.git` });
    expect(byRemote).toMatchObject({ resolved_by: "git_remote", project: { id: created.project.id } });
    expect((await h.store.resolveProject(a.base, { git_root_commit: root })).resolved_by).toBe("root_commit");
    expect((await h.store.resolveProject(a.base, { project: repo })).resolved_by).toBe("cortex_json");
    expect(await status(h.store.resolveProject(a.base, { cwd: `C:/code/${repo}` }))).toBe(400);
    expect(await status(h.store.resolveProject(a.base, { workspace: "forbidden-ws", git_remote: "github.com/acme/x" }))).toBe(403);
  });

  test("settings persist across restarts and budgets, jobs and vault outbox behave", async () => {
    const updated = await h.store.updateSettings(h.admin, { daily_cost_cap_usd: 0.01, vault_sync_enabled: true, reranker_mode: "bm25-only" });
    expect(updated).toMatchObject({ daily_cost_cap_usd: 0.01, vault_sync_enabled: true, reranker_mode: "bm25-only" });
    const restarted = await h.reopen();
    expect(await restarted.getSettings(h.admin)).toMatchObject({ daily_cost_cap_usd: 0.01, reranker_mode: "bm25-only" });
    expect(await status(h.store.updateSettings(h.admin, { daily_token_cap: -1 }))).toBe(400);

    const op = await h.store.reserveOperation(TENANT, { model: "gpt-5-nano", estimated_usd: 0.004, estimated_tokens: 1000 });
    await h.store.settleOperation(op.id, { cost_usd: 0.003, input_tokens: 700, output_tokens: 100 });
    expect(await status(h.store.reserveOperation(TENANT, { model: "gpt-5-mini", estimated_usd: 0.02, estimated_tokens: 10 }))).toBe(429);
    const usage = await h.store.getUsageToday(TENANT);
    expect(usage.cost_usd).toBeCloseTo(0.003, 6);
    expect(usage.tokens).toBe(800);

    const jobId = await h.store.enqueueJob(TENANT, "embed_memories", { limit: 8 });
    const claimed = await h.store.claimNextJob("worker-1", TENANT);
    expect(claimed).toMatchObject({ id: jobId, state: "running", attempts: 1, locked_by: "worker-1" });
    await h.store.completeJob(jobId, "failed", "transient", TENANT);
    h.clock.offset += 60_000;
    try {
      expect((await h.store.claimNextJob("worker-2", TENANT))?.id).toBe(jobId);
    } finally {
      h.clock.offset -= 60_000;
    }
    await h.store.completeJob(jobId, "succeeded", undefined, TENANT);
    expect(await h.store.claimNextJob("worker-3", TENANT)).toBeNull();

    const human = await h.store.createHumanMemory(h.admin, {
      content: `Release notes ${h.unique()} are drafted in the changelog folder`,
      context: "Human-entered release process note",
      scope: "workspace",
      tier: "procedural",
      kind: "procedure",
      importance: 5,
      pinned: false,
      is_user_rule: false,
    });
    const outbox = await h.store.listVaultOutbox(TENANT, 500);
    const entry = outbox.find((o) => o.memory_id === human.id)!;
    expect(entry).toMatchObject({ operation: "upsert", path: `90-Memory/default/${human.id}.md` });
    expect(entry.memory?.content).toBe(human.content);
    await h.store.markVaultOutboxSent(entry.id, TENANT);
    expect((await h.store.listVaultOutbox(TENANT, 500)).map((o) => o.id)).not.toContain(entry.id);
    await h.store.updateSettings(h.admin, { daily_cost_cap_usd: 0.5 });
  });

  test("learning and research profile operations", async () => {
    const a = await h.agent();
    const attempt = await h.store.recordLearningAttempt(a.ctx, { client_op_id: h.unique("op"), concept: "Closures", response: "Forgot captured scope", correct: false });
    expect((await h.store.listDueReviews(a.ctx, {})).items.map((i) => i.concept_id)).toContain(attempt.concept_id);
    await h.store.recordLearningAttempt(a.ctx, { client_op_id: h.unique("op"), concept: "Closures", response: "Explained captured scope", correct: true });
    expect((await h.store.listDueReviews(a.ctx, {})).items.map((i) => i.concept_id)).not.toContain(attempt.concept_id);

    const evidence = (await h.store.save(a.ctx, saveInput(h.unique("op"), item({ kind: "evidence", content: "Benchmark shows HNSW recall 0.97 at ef 64" })))).results[0]!.id!;
    const claim = await h.store.addResearchClaim(a.ctx, { client_op_id: h.unique("op"), claim: "HNSW is accurate enough for our recall budget", evidence_ids: [evidence] });
    const claims = await h.store.listResearchClaims(a.ctx, {});
    expect(claims.items.find((c) => c.id === claim.claim_id)).toMatchObject({ evidence_ids: [evidence] });
  });

  test("graph extraction retries an embedded record until a valid result, including an empty one", async () => {
    const a = await h.agent();
    const saved = await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "No named objects in this observation." })));
    const memory_id = saved.results[0]!.id!;
    const pending = async () => (await h.store.listMemoriesNeedingExtraction(TENANT, 500)).find((m) => m.id === memory_id);
    expect(await pending()).toBeUndefined();
    const deletion_generation = await h.store.getDeletionGeneration(TENANT);
    await h.store.saveMemoryEmbedding(TENANT, memory_id, vector(2), deletion_generation);
    const candidate = (await pending())!;
    expect(candidate.id).toBe(memory_id);
    const extraction = { content_hash: candidate.content_hash, deletion_generation };
    expect(await status(h.store.recordEntityLinks(TENANT, {
      memory_id, entities: [], extraction: { ...extraction, deletion_generation: deletion_generation - 1 },
    }))).toBe(409);
    expect(await pending()).toBeDefined();
    await h.store.recordEntityLinks(TENANT, { memory_id, entities: [], extraction });
    expect(await pending()).toBeUndefined();
  });

  test("dashboard views: overview, entity graph, mental model cards, projects and tokens", async () => {
    const a = await h.agent();
    const memory = (await h.store.save(a.ctx, saveInput(h.unique("op"), item({ content: "Payments service talks to Stripe through the billing gateway" })))).results[0]!.id!;
    const linked = await h.store.recordEntityLinks(TENANT, {
      memory_id: memory,
      entities: [
        { name: "Payments Service", type: "service", description: "Handles card payments" },
        { name: "Stripe", type: "service" },
      ],
      edges: [{ subject: "Payments Service", predicate: "depends_on", object: "Stripe", weight: 2 }],
    });
    expect(linked).toEqual({ entities: 2, edges: 1 });
    const graph = await h.store.getGraph(h.admin, { project_id: a.briefing.project.id });
    expect(graph.nodes.map((n) => n.name).sort()).toEqual(["Payments Service", "Stripe"]);
    expect(graph.edges).toHaveLength(1);
    const viaGraph = await h.store.recall(a.ctx, { query: "what depends on stripe" });
    expect(viaGraph.items.map((i) => i.id)).toContain(memory);
    expect((await h.store.getMemoryDetail(h.admin, memory)).entities).toHaveLength(2);

    const card = await h.store.upsertMentalModel(h.admin, {
      card_type: "project_brief",
      title: "Project State Brief",
      workspace: "default",
      project_id: a.briefing.project.id,
      summary: "Payments integration in progress",
      sections: [{ heading: "Decisions", bullets: [{ text: "Stripe via billing gateway", cited_ids: [memory] }] }],
    });
    expect(card).toMatchObject({ card_type: "project_brief", version: 1, cited_memory_ids: [memory] });
    expect(card.markdown).toContain("## Decisions");
    const refreshed = await h.store.refreshMentalModel(h.admin, card.id);
    expect(refreshed.version).toBe(2);
    expect((await h.store.listMentalModels(a.ctx, {})).map((c) => c.id)).toContain(card.id);

    const overview = await h.store.getOverview(h.admin);
    expect(overview.counts.total).toBeGreaterThan(0);
    expect(overview.counts.active_tokens).toBeGreaterThan(0);
    expect(overview.recent_activity.length).toBeGreaterThan(0);
    const projects = await h.store.listProjects(h.admin);
    expect(projects.find((p) => p.id === a.briefing.project.id)?.memory_count).toBeGreaterThan(0);
    const list = await h.store.listMemories(h.admin, { q: "billing gateway", limit: 5 });
    expect(list.items.map((m) => m.id)).toContain(memory);
    expect(list.items[0]).toHaveProperty("fsrs_retrievability");
  });

  test("consolidation decays expired working memory under generation fencing", async () => {
    const a = await h.agent();
    const working = (await h.store.save(a.ctx, saveInput(h.unique("op"), item({ kind: "task-state", content: "Halfway through migrating the cron runner" })))).results[0]!.id!;
    h.clock.offset += 80 * 3_600_000;
    try {
      const result = await h.store.runConsolidationDataPass(TENANT);
      expect(result.ok).toBe(true);
      expect(result.decayed_records).toBeGreaterThanOrEqual(1);
      expect(result.deletion_generation).toBe(await h.store.getDeletionGeneration(TENANT));
    } finally {
      h.clock.offset -= 80 * 3_600_000;
    }
    expect((await h.store.getMemoryDetail(h.admin, working)).memory.status).toBe("dormant");
    expect((await h.store.getOverview(h.admin)).worker.last_consolidation_at).not.toBeNull();
  });
}

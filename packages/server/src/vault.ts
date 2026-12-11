import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { redact } from "@cortex/kernel";
import type { MemoryRecord } from "@cortex/kernel";
import type { VaultOutboxItem } from "@cortex/db";
import { errorMessage } from "./log";
import type { Logger } from "./log";

const run = promisify(execFile);
const BRANCH = "main";

export function renderVaultNote(memory: MemoryRecord): string {
  const meta: Record<string, string | number | boolean | null> = {
    id: memory.id,
    kind: memory.kind,
    tier: memory.tier,
    scope: memory.scope_kind,
    workspace: memory.workspace,
    project_id: memory.project_id,
    trust_level: memory.trust_level,
    importance: memory.importance,
    pinned: memory.pinned,
    valid_from: memory.valid_from,
    updated_at: memory.updated_at,
  };
  const frontmatter = Object.entries(meta).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return ["---", ...frontmatter, "---", "", memory.content, "", `> Context: ${memory.context}`, ""].join("\n");
}

/**
 * One-way Markdown projection of the outbox into a local directory. Publishing replaces the
 * remote branch with a single orphan commit so Git history never retains forgotten content.
 */
export class VaultProjector {
  private readonly root: string;

  constructor(
    dir: string,
    private readonly gitUrl: string | null,
    private readonly logger: Logger,
  ) {
    this.root = resolve(dir);
  }

  /** Applies outbox entries to disk and returns the ids that were handled. */
  async apply(items: VaultOutboxItem[]): Promise<string[]> {
    const handled: string[] = [];
    for (const item of items) {
      const target = resolve(this.root, item.path);
      if (!target.startsWith(this.root + sep) || !target.endsWith(".md")) {
        this.logger.warn("vault.unsafe_path", { outbox_id: item.id });
        handled.push(item.id);
        continue;
      }
      if (item.operation === "upsert" && item.memory?.status === "active") {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, renderVaultNote(item.memory), "utf8");
      } else {
        await rm(target, { force: true });
      }
      handled.push(item.id);
    }
    return handled;
  }

  async publish(): Promise<boolean> {
    if (!this.gitUrl) return false;
    await mkdir(this.root, { recursive: true });
    const git = (...args: string[]) =>
      run("git", ["-c", "user.name=Cortex", "-c", "user.email=cortex@localhost", ...args], {
        cwd: this.root,
        timeout: 120_000,
        windowsHide: true,
      });
    try {
      if (!existsSync(resolve(this.root, ".git"))) {
        await git("init", "-q");
        await git("remote", "add", "origin", this.gitUrl);
      } else await git("remote", "set-url", "origin", this.gitUrl);
      const snapshot = `cortex-snapshot-${Date.now()}`;
      await git("checkout", "-q", "--orphan", snapshot);
      await git("add", "-A");
      await git("commit", "-q", "--allow-empty", "-m", `Cortex vault snapshot ${new Date().toISOString()}`);
      await git("branch", "-M", BRANCH);
      const { stdout } = await git("for-each-ref", "--format=%(refname:short)", "refs/heads/");
      for (const branch of stdout.split(/\r?\n/).filter((b) => b && b !== BRANCH)) await git("branch", "-D", branch);
      await git("push", "-q", "--force", "origin", BRANCH);
      await git("reflog", "expire", "--expire=now", "--all");
      await git("gc", "-q", "--prune=now");
      return true;
    } catch (error) {
      this.logger.error("vault.publish_failed", { error: redact(errorMessage(error)).text });
      return false;
    }
  }
}

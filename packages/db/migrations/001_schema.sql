BEGIN;
CREATE SCHEMA IF NOT EXISTS extensions;
SET LOCAL search_path = public, extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspaces (
  tenant_id uuid NOT NULL REFERENCES tenants,
  slug text NOT NULL,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, slug)
);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workspace text NOT NULL,
  slug text NOT NULL,
  name text NOT NULL,
  project_key text NOT NULL,
  isolated boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  UNIQUE (tenant_id, workspace, slug),
  UNIQUE (tenant_id, workspace, project_key),
  UNIQUE (tenant_id, workspace, id)
);

CREATE TABLE IF NOT EXISTS project_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workspace text NOT NULL,
  project_id uuid NOT NULL,
  alias text NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  FOREIGN KEY (tenant_id, workspace, project_id) REFERENCES projects (tenant_id, workspace, id),
  UNIQUE (tenant_id, workspace, alias)
);

CREATE TABLE IF NOT EXISTS agent_installs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  label text NOT NULL,
  machine_name text NOT NULL DEFAULT '',
  agent_kind text NOT NULL CHECK (agent_kind IN ('claude-code', 'codex', 'cursor', 'opencode', 'gemini-cli', 'antigravity', 'custom')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  trust_level text NOT NULL CHECK (trust_level IN ('human', 'user_stated_verified', 'user_stated', 'observed', 'tool', 'inferred', 'external') AND trust_level <> 'human'),
  max_write_scope text NOT NULL CHECK (max_write_scope IN ('session', 'project', 'workspace', 'global', 'agent_private')),
  allowed_workspaces text[] NOT NULL DEFAULT '{}',
  revoked_at timestamptz,
  quarantined_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workspace text NOT NULL,
  project_id uuid NOT NULL,
  principal_id text NOT NULL,
  agent_install_id uuid,
  client_session_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  FOREIGN KEY (tenant_id, workspace, project_id) REFERENCES projects (tenant_id, workspace, id),
  FOREIGN KEY (tenant_id, agent_install_id) REFERENCES agent_installs (tenant_id, id),
  UNIQUE (tenant_id, workspace, project_id, id),
  UNIQUE (tenant_id, project_id, principal_id, client_session_ref)
);

CREATE TABLE IF NOT EXISTS client_ops (
  tenant_id uuid NOT NULL REFERENCES tenants,
  client_op_id text NOT NULL,
  principal_id text NOT NULL,
  workspace text NOT NULL,
  project_id uuid,
  session_id uuid,
  request_hash text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, client_op_id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  FOREIGN KEY (tenant_id, workspace, project_id) REFERENCES projects (tenant_id, workspace, id),
  FOREIGN KEY (tenant_id, workspace, project_id, session_id) REFERENCES sessions (tenant_id, workspace, project_id, id)
);

CREATE TABLE IF NOT EXISTS memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workspace text NOT NULL,
  project_id uuid,
  session_id uuid,
  agent_kind text CHECK (agent_kind IN ('claude-code', 'codex', 'cursor', 'opencode', 'gemini-cli', 'antigravity', 'custom')),
  scope_kind text NOT NULL CHECK (scope_kind IN ('session', 'project', 'workspace', 'global', 'agent_private')),
  agent_install_id uuid,
  tier text NOT NULL CHECK (tier IN ('working', 'episodic', 'semantic', 'procedural', 'prospective')),
  kind text NOT NULL CHECK (kind IN ('fact', 'preference', 'decision', 'procedure', 'gotcha', 'event', 'task-state', 'tool-outcome', 'personal-fact', 'project-context', 'goal', 'open-loop', 'condensed', 'prior-knowledge', 'quiz-attempt', 'demonstrated-skill', 'misconception', 'hint-required', 'teaching-intervention', 'retention-check', 'learning-preference', 'next-review', 'idea', 'hypothesis', 'claim', 'source', 'quotation', 'evidence', 'counter-evidence', 'experiment', 'open-question', 'conclusion', 'superseded-conclusion')),
  status text NOT NULL CHECK (status IN ('active', 'pending_review', 'superseded', 'invalidated', 'conflicted', 'dormant', 'archived', 'rejected', 'forgotten')),
  trust_level text NOT NULL CHECK (trust_level IN ('human', 'user_stated_verified', 'user_stated', 'observed', 'tool', 'inferred', 'external')),
  evidence_type text NOT NULL CHECK (evidence_type IN ('explicit', 'observed', 'inferred', 'source', 'quiz', 'tool', 'agent_report')),
  visibility text NOT NULL DEFAULT 'visible' CHECK (visibility IN ('visible','hidden','quarantined')),
  content text NOT NULL,
  context text NOT NULL,
  content_hash text NOT NULL,
  slot_key text,
  subject text,
  attribute text,
  qualifiers jsonb NOT NULL DEFAULT '{}',
  importance smallint NOT NULL DEFAULT 5 CHECK (importance BETWEEN 1 AND 10),
  confidence double precision NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1),
  pinned boolean NOT NULL DEFAULT false,
  strength double precision NOT NULL DEFAULT 0.5 CHECK (strength BETWEEN 0 AND 1),
  stability_days double precision NOT NULL DEFAULT 1 CHECK (stability_days BETWEEN 0.1 AND 3650),
  retrieval_count integer NOT NULL DEFAULT 0 CHECK (retrieval_count >= 0),
  reinforcement_count integer NOT NULL DEFAULT 0 CHECK (reinforcement_count >= 0),
  last_reinforced_at timestamptz,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_until timestamptz,
  valid_range tstzrange GENERATED ALWAYS AS (tstzrange(valid_from, valid_until, '[)')) STORED,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  invalidated_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  supersedes_id uuid,
  superseded_by uuid,
  target_scope text CHECK (target_scope IN ('session', 'project', 'workspace', 'global', 'agent_private')),
  review_reason text,
  expires_at timestamptz,
  embedding halfvec(1024),
  tsv_simple tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(content,'') || ' ' || coalesce(context,''))) STORED,
  tsv_english tsvector GENERATED ALWAYS AS (to_tsvector('english', coalesce(content,'') || ' ' || coalesce(context,''))) STORED,
  applies_to_agents text[] NOT NULL DEFAULT '{}',
  deletion_generation bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  FOREIGN KEY (tenant_id, workspace, project_id) REFERENCES projects (tenant_id, workspace, id),
  FOREIGN KEY (tenant_id, workspace, project_id, session_id) REFERENCES sessions (tenant_id, workspace, project_id, id),
  CHECK (session_id IS NULL OR project_id IS NOT NULL),
  CHECK (scope_kind NOT IN ('project','session','agent_private') OR project_id IS NOT NULL),
  CHECK (scope_kind <> 'session' OR session_id IS NOT NULL),
  CHECK (scope_kind <> 'agent_private' OR agent_kind IS NOT NULL),
  CHECK (status <> 'pending_review' OR (session_id IS NOT NULL AND target_scope IS NOT NULL AND review_reason IS NOT NULL)),
  FOREIGN KEY (tenant_id, agent_install_id) REFERENCES agent_installs (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id) REFERENCES memories (tenant_id, id),
  FOREIGN KEY (tenant_id, superseded_by) REFERENCES memories (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS memory_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  memory_id uuid NOT NULL,
  version integer NOT NULL,
  snapshot jsonb NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz,
  recorded_at timestamptz NOT NULL,
  invalidated_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id),
  UNIQUE (tenant_id, memory_id, version)
);

-- Version identities, hashes and bi-temporal stamps are immutable. Keep recoverable
-- content separately so forget can erase every edition without rewriting the audit log.
CREATE TABLE IF NOT EXISTS memory_version_payloads (
  tenant_id uuid NOT NULL,
  memory_id uuid NOT NULL,
  version integer NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (tenant_id, memory_id, version),
  FOREIGN KEY (tenant_id, memory_id, version) REFERENCES memory_versions (tenant_id, memory_id, version)
);

CREATE TABLE IF NOT EXISTS memory_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  memory_id uuid NOT NULL,
  workspace text NOT NULL,
  project_id uuid,
  session_id uuid,
  agent_kind text CHECK (agent_kind IN ('claude-code', 'codex', 'cursor', 'opencode', 'gemini-cli', 'antigravity', 'custom')),
  scope_kind text NOT NULL CHECK (scope_kind IN ('session', 'project', 'workspace', 'global', 'agent_private')),
  quote text,
  quote_attested boolean NOT NULL DEFAULT false,
  file_path text,
  commit_sha text,
  message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  FOREIGN KEY (tenant_id, workspace, project_id) REFERENCES projects (tenant_id, workspace, id),
  FOREIGN KEY (tenant_id, workspace, project_id, session_id) REFERENCES sessions (tenant_id, workspace, project_id, id),
  CHECK (session_id IS NULL OR project_id IS NOT NULL),
  CHECK (scope_kind NOT IN ('project','session','agent_private') OR project_id IS NOT NULL),
  CHECK (scope_kind <> 'session' OR session_id IS NOT NULL),
  CHECK (scope_kind <> 'agent_private' OR agent_kind IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS memory_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  memory_id uuid NOT NULL,
  event_type text NOT NULL,
  principal_id text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workspace text NOT NULL,
  project_id uuid,
  canonical_name text NOT NULL CHECK (canonical_name = lower(btrim(canonical_name)) AND canonical_name <> ''),
  type text NOT NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  embedding halfvec(1024),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  FOREIGN KEY (tenant_id, workspace, project_id) REFERENCES projects (tenant_id, workspace, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, workspace, project_id, type, canonical_name)
);

CREATE TABLE IF NOT EXISTS memory_entities (
  tenant_id uuid NOT NULL REFERENCES tenants,
  memory_id uuid NOT NULL,
  entity_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id),
  FOREIGN KEY (tenant_id, entity_id) REFERENCES entities (tenant_id, id),
  PRIMARY KEY (tenant_id,memory_id,entity_id)
);

CREATE TABLE IF NOT EXISTS edges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  subject_id uuid NOT NULL,
  predicate text NOT NULL,
  object_id uuid NOT NULL,
  weight double precision NOT NULL DEFAULT 1,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_until timestamptz,
  evidence_memory_id uuid NOT NULL,
  confidence double precision NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, subject_id) REFERENCES entities (tenant_id, id),
  FOREIGN KEY (tenant_id, object_id) REFERENCES entities (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_memory_id) REFERENCES memories (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS mental_models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workspace text NOT NULL,
  project_id uuid,
  kind text NOT NULL,
  title text NOT NULL,
  markdown text NOT NULL,
  cited_memory_ids uuid[] NOT NULL DEFAULT '{}',
  refreshed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  FOREIGN KEY (tenant_id, workspace, project_id) REFERENCES projects (tenant_id, workspace, id)
);

CREATE TABLE IF NOT EXISTS prospective_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  memory_id uuid NOT NULL,
  handoff_to text,
  trigger_paths text[] NOT NULL DEFAULT '{}',
  trigger_terms text[] NOT NULL DEFAULT '{}',
  due_at timestamptz,
  resolved_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS review_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  memory_id uuid NOT NULL,
  reason text NOT NULL,
  target_scope text NOT NULL CHECK (target_scope IN ('session', 'project', 'workspace', 'global', 'agent_private')),
  proposed_content text,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','resolved')),
  resolved_by text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS conflicts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  memory_a_id uuid NOT NULL,
  memory_b_id uuid NOT NULL,
  slot_key text NOT NULL,
  reason text NOT NULL,
  resolution text,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','resolved')),
  resolved_by text,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_a_id) REFERENCES memories (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_b_id) REFERENCES memories (tenant_id, id),
  CHECK (memory_a_id <> memory_b_id)
);

CREATE TABLE IF NOT EXISTS suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  kind text NOT NULL CHECK (kind IN ('content','memory')),
  value text NOT NULL,
  shingles text[] NOT NULL DEFAULT '{}',
  scope jsonb,
  reason text NOT NULL,
  deletion_generation bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS suppression_shingles (
  tenant_id uuid NOT NULL REFERENCES tenants,
  shingle text NOT NULL,
  suppression_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, suppression_id) REFERENCES suppressions (tenant_id, id) ON DELETE CASCADE,
  PRIMARY KEY (tenant_id,shingle,suppression_id)
);

CREATE TABLE IF NOT EXISTS deletion_ledger (
  tenant_id uuid NOT NULL REFERENCES tenants,
  generation bigserial PRIMARY KEY,
  target_memory_id uuid NOT NULL,
  content_hash text NOT NULL,
  shingles text[] NOT NULL DEFAULT '{}',
  scope jsonb,
  reason text NOT NULL,
  purged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed')),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  deletion_generation_at_enqueue bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  model text NOT NULL,
  status text NOT NULL,
  reserved_cost_usd numeric NOT NULL DEFAULT 0 CHECK (reserved_cost_usd >= 0),
  cost_usd numeric NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS recall_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  principal_id text NOT NULL,
  workspace text NOT NULL,
  project_id uuid,
  session_id uuid,
  query_hash text NOT NULL,
  returned_ids uuid[] NOT NULL DEFAULT '{}',
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  abstained boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  FOREIGN KEY (tenant_id, workspace, project_id) REFERENCES projects (tenant_id, workspace, id),
  FOREIGN KEY (tenant_id, session_id) REFERENCES sessions (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS vault_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  memory_id uuid,
  operation text NOT NULL CHECK (operation IN ('upsert','delete')),
  path text NOT NULL,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS training_telemetry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  task_type text NOT NULL,
  input_payload jsonb NOT NULL,
  proposed_output jsonb NOT NULL,
  human_action text NOT NULL,
  final_output jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS learning_concepts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  workspace text NOT NULL,
  project_id uuid NOT NULL,
  concept text NOT NULL,
  due_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, workspace) REFERENCES workspaces (tenant_id, slug),
  FOREIGN KEY (tenant_id, workspace, project_id) REFERENCES projects (tenant_id, workspace, id),
  UNIQUE (tenant_id, workspace, project_id, concept)
);

CREATE TABLE IF NOT EXISTS learning_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  concept_id uuid NOT NULL,
  memory_id uuid NOT NULL,
  response text NOT NULL,
  correct boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, concept_id) REFERENCES learning_concepts (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS research_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  memory_id uuid NOT NULL,
  claim text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id)
);

CREATE TABLE IF NOT EXISTS claim_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  claim_id uuid NOT NULL,
  memory_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, claim_id) REFERENCES research_claims (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS memories_embedding_hnsw ON memories USING hnsw (embedding halfvec_cosine_ops)
  WITH (m = 16, ef_construction = 64);
CREATE INDEX IF NOT EXISTS memories_simple_gin ON memories USING gin (tsv_simple);
CREATE INDEX IF NOT EXISTS memories_english_gin ON memories USING gin (tsv_english);
CREATE INDEX IF NOT EXISTS memories_trigram_gin ON memories USING gin (content gin_trgm_ops);
CREATE INDEX IF NOT EXISTS memories_valid_gist ON memories USING gist (valid_range);
CREATE INDEX IF NOT EXISTS memories_scope ON memories (tenant_id, status, scope_kind, project_id);
CREATE INDEX IF NOT EXISTS memories_active_recent ON memories (tenant_id, workspace, scope_kind, updated_at DESC) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS memories_active_slot ON memories (tenant_id, slot_key, updated_at DESC) WHERE status = 'active' AND slot_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS prospective_paths ON prospective_items USING gin (trigger_paths);
CREATE INDEX IF NOT EXISTS prospective_terms ON prospective_items USING gin (trigger_terms);
CREATE INDEX IF NOT EXISTS jobs_ready ON jobs (tenant_id, available_at, id) WHERE state = 'queued';
CREATE INDEX IF NOT EXISTS operations_budget ON operations (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS ledger_replay ON deletion_ledger (tenant_id, generation);
CREATE INDEX IF NOT EXISTS sources_by_memory ON memory_sources (tenant_id, memory_id);

CREATE OR REPLACE FUNCTION cortex_version_stamp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN NEW.version := 1;
  ELSE
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.id <> OLD.id THEN
      RAISE EXCEPTION 'Memory identity is immutable';
    END IF;
    NEW.version := OLD.version + 1;
    IF OLD.status = 'forgotten' AND NEW.status <> 'forgotten' THEN
      RAISE EXCEPTION 'Forgotten memory cannot be reactivated';
    END IF;
  END IF;
  IF NEW.status = 'forgotten' THEN
    NEW.content := '[forgotten]';
    NEW.context := '';
    NEW.embedding := NULL;
    NEW.slot_key := NULL;
    NEW.subject := NULL;
    NEW.attribute := NULL;
    NEW.qualifiers := '{}';
    NEW.review_reason := NULL;
    NEW.target_scope := NULL;
  END IF;
  NEW.recorded_at := clock_timestamp();
  NEW.updated_at := NEW.recorded_at;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER memories_version_stamp BEFORE INSERT OR UPDATE ON memories
  FOR EACH ROW EXECUTE FUNCTION cortex_version_stamp();

CREATE OR REPLACE FUNCTION cortex_record_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO public.memory_versions (tenant_id, memory_id, version, snapshot, valid_from, valid_until, recorded_at, invalidated_at)
    VALUES (NEW.tenant_id, NEW.id, NEW.version, jsonb_build_object('status', NEW.status, 'content_hash', NEW.content_hash),
      NEW.valid_from, NEW.valid_until, NEW.recorded_at, NEW.invalidated_at);
  IF NEW.status = 'forgotten' THEN
    DELETE FROM public.memory_version_payloads WHERE tenant_id = NEW.tenant_id AND memory_id = NEW.id;
  ELSE
    INSERT INTO public.memory_version_payloads (tenant_id, memory_id, version, payload)
      VALUES (NEW.tenant_id, NEW.id, NEW.version, to_jsonb(NEW) - ARRAY['embedding','tsv_simple','tsv_english','valid_range']);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION cortex_record_version() FROM PUBLIC;
CREATE OR REPLACE TRIGGER memories_audit AFTER INSERT OR UPDATE ON memories
  FOR EACH ROW EXECUTE FUNCTION cortex_record_version();

CREATE OR REPLACE FUNCTION cortex_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
CREATE OR REPLACE TRIGGER deletion_ledger_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON deletion_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION cortex_reject_mutation();
-- Serialize ledger appends before nextval is evaluated. A replay checkpoint can
-- safely advance to the largest committed generation even with concurrent forgets.
CREATE OR REPLACE FUNCTION cortex_order_ledger_appends() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(1330463564, 1);
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER deletion_ledger_order BEFORE INSERT ON deletion_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION cortex_order_ledger_appends();
CREATE OR REPLACE TRIGGER memory_versions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON memory_versions
  FOR EACH STATEMENT EXECUTE FUNCTION cortex_reject_mutation();
COMMIT;

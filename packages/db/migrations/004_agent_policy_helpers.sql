BEGIN;
SET LOCAL search_path = public, extensions;

-- Columns needed by the dashboard contract and the worker. All additions are idempotent.
ALTER TABLE memories ADD COLUMN IF NOT EXISTS is_user_rule boolean NOT NULL DEFAULT false;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'memories_user_rule_is_human'
      AND conrelid = 'public.memories'::regclass) THEN
    -- Installs can never hold human trust, so agents can never author behavioral rules.
    ALTER TABLE memories ADD CONSTRAINT memories_user_rule_is_human CHECK (NOT is_user_rule OR trust_level = 'human');
  END IF;
END $$;
ALTER TABLE agent_installs ADD COLUMN IF NOT EXISTS token_prefix text NOT NULL DEFAULT '';
ALTER TABLE agent_installs ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS git_remote text;
ALTER TABLE entities ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE mental_models ADD COLUMN IF NOT EXISTS card jsonb NOT NULL DEFAULT '{}';
ALTER TABLE mental_models ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
ALTER TABLE review_items ADD COLUMN IF NOT EXISTS decision text CHECK (decision IN ('approve','reject'));
ALTER TABLE review_items ADD COLUMN IF NOT EXISTS resolution_note text;
ALTER TABLE deletion_ledger ADD COLUMN IF NOT EXISTS receipt_id uuid;
ALTER TABLE deletion_ledger ADD COLUMN IF NOT EXISTS actor text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS locked_by text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS last_error text;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS finished_at timestamptz;
ALTER TABLE operations ADD COLUMN IF NOT EXISTS reserved_tokens bigint NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0);
ALTER TABLE operations ADD COLUMN IF NOT EXISTS settled_at timestamptz;

CREATE TABLE IF NOT EXISTS runtime_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants,
  settings jsonb NOT NULL DEFAULT '{}',
  worker_state jsonb NOT NULL DEFAULT '{}',
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS activity_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants,
  principal_id text NOT NULL,
  type text NOT NULL CHECK (type IN ('save','recall','wrap','review_approved','review_rejected','conflict_resolved',
    'consolidation','forget','token_minted','token_revoked')),
  agent_kind text NOT NULL,
  summary text NOT NULL,
  detail text,
  scope text CHECK (scope IN ('session', 'project', 'workspace', 'global', 'agent_private')),
  memory_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, memory_id) REFERENCES memories (tenant_id, id)
);

CREATE INDEX IF NOT EXISTS activity_recent ON activity_log (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS memories_install ON memories (tenant_id, agent_install_id);
CREATE INDEX IF NOT EXISTS memories_hash ON memories (tenant_id, content_hash);
CREATE INDEX IF NOT EXISTS memories_needs_embedding ON memories (tenant_id, created_at)
  WHERE embedding IS NULL AND status IN ('active','pending_review','dormant');
CREATE INDEX IF NOT EXISTS review_items_state ON review_items (tenant_id, state, created_at DESC);
CREATE INDEX IF NOT EXISTS review_items_memory ON review_items (tenant_id, memory_id);
CREATE INDEX IF NOT EXISTS conflicts_state ON conflicts (tenant_id, state, created_at DESC);
CREATE INDEX IF NOT EXISTS memory_entities_entity ON memory_entities (tenant_id, entity_id);
CREATE INDEX IF NOT EXISTS edges_subject ON edges (tenant_id, subject_id);
CREATE INDEX IF NOT EXISTS edges_object ON edges (tenant_id, object_id);
CREATE INDEX IF NOT EXISTS edges_evidence ON edges (tenant_id, evidence_memory_id);
CREATE INDEX IF NOT EXISTS prospective_memory ON prospective_items (tenant_id, memory_id);
CREATE INDEX IF NOT EXISTS jobs_running ON jobs (tenant_id, locked_at) WHERE state = 'running';
CREATE INDEX IF NOT EXISTS vault_outbox_pending ON vault_outbox (tenant_id, created_at) WHERE processed_at IS NULL;
CREATE INDEX IF NOT EXISTS events_memory ON memory_events (tenant_id, memory_id, created_at);
CREATE INDEX IF NOT EXISTS ledger_receipt ON deletion_ledger (tenant_id, receipt_id);

DO $$
DECLARE tbl text; api_role text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['runtime_settings', 'activity_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, cortex_app',tbl);
    FOREACH api_role IN ARRAY ARRAY['anon','authenticated'] LOOP
      IF EXISTS (SELECT FROM pg_roles WHERE rolname = api_role) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',tbl,api_role);
      END IF;
    END LOOP;
  END LOOP;
END $$;

DROP POLICY IF EXISTS cortex_select ON runtime_settings;
CREATE POLICY cortex_select ON runtime_settings FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND cortex_policy.admin());
DROP POLICY IF EXISTS cortex_insert ON runtime_settings;
CREATE POLICY cortex_insert ON runtime_settings FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND cortex_policy.admin());
DROP POLICY IF EXISTS cortex_update ON runtime_settings;
CREATE POLICY cortex_update ON runtime_settings FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND cortex_policy.admin())
  WITH CHECK (cortex_policy.tenant(tenant_id) AND cortex_policy.admin());
GRANT SELECT, INSERT, UPDATE ON runtime_settings TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON activity_log;
CREATE POLICY cortex_select ON activity_log FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND cortex_policy.admin());
DROP POLICY IF EXISTS cortex_insert ON activity_log;
CREATE POLICY cortex_insert ON activity_log FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND principal_id = cortex_policy.setting('principal_id'));
GRANT SELECT, INSERT ON activity_log TO cortex_app;

GRANT SELECT (token_prefix, last_seen_at) ON agent_installs TO cortex_app;

-- A human admin without a project binding is the dashboard. It is not inside an
-- isolated project, so it may read and write workspace and global rows.
CREATE OR REPLACE FUNCTION cortex_policy.isolated() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN cortex_policy.setting('project_id') IS NULL THEN NOT cortex_policy.admin()
    ELSE coalesce((SELECT isolated FROM public.projects
      WHERE cortex_policy.tenant(tenant_id) AND cortex_policy.project(workspace,id)), true) END
$$;
CREATE OR REPLACE FUNCTION cortex_policy.admin_overview() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT cortex_policy.admin() AND cortex_policy.setting('project_id') IS NULL $$;

DROP POLICY IF EXISTS cortex_admin_overview ON memories;
CREATE POLICY cortex_admin_overview ON memories FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND cortex_policy.admin_overview() AND cortex_policy.member(workspace));
DROP POLICY IF EXISTS cortex_admin_overview ON memory_sources;
CREATE POLICY cortex_admin_overview ON memory_sources FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND cortex_policy.admin_overview() AND cortex_policy.member(workspace)
    AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_sources.memory_id));
DROP POLICY IF EXISTS cortex_admin_overview ON mental_models;
CREATE POLICY cortex_admin_overview ON mental_models FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND cortex_policy.admin_overview() AND cortex_policy.member(workspace));

-- Mirrors the memories SELECT policies for SECURITY DEFINER helpers, which bypass RLS.
CREATE OR REPLACE FUNCTION cortex_policy.memory_readable(m public.memories) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT cortex_policy.tenant(m.tenant_id) AND (
    (cortex_policy.admin_overview() AND cortex_policy.member(m.workspace))
    OR (m.visibility = 'visible' AND cortex_policy.scope_visible(m.scope_kind,m.workspace,m.project_id,m.session_id,m.agent_kind,
          cortex_policy.admin() OR (m.agent_install_id IS NULL AND m.trust_level IN ('human','observed')))
      AND (m.status <> 'pending_review' OR cortex_policy.admin()
        OR (cortex_policy.project(m.workspace,m.project_id) AND m.session_id::text = cortex_policy.setting('session_id')))
      AND (m.status NOT IN ('forgotten','rejected') OR cortex_policy.admin())))
$$;

CREATE OR REPLACE FUNCTION cortex_policy.active_install(writable boolean) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM public.agent_installs i
    WHERE cortex_policy.tenant(i.tenant_id) AND i.id::text = cortex_policy.setting('agent_install_id')
      AND i.agent_kind = cortex_policy.setting('agent_kind') AND i.revoked_at IS NULL
      AND (NOT writable OR i.quarantined_at IS NULL)
      AND (cortex_policy.setting('workspace') = ANY(i.allowed_workspaces) OR '*' = ANY(i.allowed_workspaces)))
$$;

-- Same semantics as @cortex/kernel scopeCovers().
CREATE OR REPLACE FUNCTION cortex_policy.scope_covers(s jsonb, t jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(CASE
    WHEN s->>'tenant_id' IS DISTINCT FROM t->>'tenant_id' THEN false
    WHEN s->>'scope_kind' = 'global' OR t->>'scope_kind' = 'global' THEN true
    WHEN s->>'workspace' IS DISTINCT FROM t->>'workspace' THEN false
    WHEN s->>'scope_kind' = 'workspace' OR t->>'scope_kind' = 'workspace' THEN true
    WHEN coalesce(s->>'project_id','') = '' OR s->>'project_id' IS DISTINCT FROM t->>'project_id' THEN false
    WHEN s->>'scope_kind' = 'project' OR t->>'scope_kind' = 'project' THEN true
    WHEN s->>'scope_kind' = 'agent_private' THEN
      t->>'scope_kind' = 'agent_private' AND coalesce(s->>'agent_kind','') <> '' AND s->>'agent_kind' = t->>'agent_kind'
    ELSE s->>'scope_kind' = 'session' AND t->>'scope_kind' = 'session'
      AND coalesce(s->>'session_id','') <> '' AND s->>'session_id' = t->>'session_id'
  END, false)
$$;

-- Same semantics as @cortex/kernel jaccard() over distinct values.
CREATE OR REPLACE FUNCTION cortex_policy.jaccard(a text[], b text[]) RETURNS double precision
LANGUAGE sql IMMUTABLE AS $$
  WITH sa AS (SELECT DISTINCT x FROM unnest(coalesce(a,'{}')) x),
    sb AS (SELECT DISTINCT x FROM unnest(coalesce(b,'{}')) x),
    n AS (SELECT (SELECT count(*) FROM sa)::float8 AS na, (SELECT count(*) FROM sb)::float8 AS nb,
      (SELECT count(*) FROM sa JOIN sb USING (x))::float8 AS ni)
  SELECT CASE WHEN na + nb = 0 THEN 1 ELSE ni / (na + nb - ni) END FROM n
$$;

-- Bootstraps authentication. Revoked or unknown digests return nothing (401); quarantined
-- installs authenticate for reads and the server refuses their writes (403).
CREATE OR REPLACE FUNCTION cortex_policy.authenticate_install_v2(p_token_hash text)
RETURNS TABLE (id uuid, tenant_id uuid, label text, machine_name text, agent_kind text, trust_level text,
  max_write_scope text, allowed_workspaces text[], quarantined_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN RETURN; END IF;
  RETURN QUERY SELECT i.id, i.tenant_id, i.label, i.machine_name, i.agent_kind, i.trust_level, i.max_write_scope,
      i.allowed_workspaces, i.quarantined_at, i.created_at
    FROM public.agent_installs i WHERE i.token_hash = p_token_hash AND i.revoked_at IS NULL;
  UPDATE public.agent_installs i SET last_seen_at = clock_timestamp()
    WHERE i.token_hash = p_token_hash AND i.revoked_at IS NULL
      AND (i.last_seen_at IS NULL OR i.last_seen_at < clock_timestamp() - interval '5 minutes');
END $$;

-- Agents stamp new rows with the generation they observed; the ledger itself stays admin-only.
CREATE OR REPLACE FUNCTION cortex_policy.current_deletion_generation() RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT coalesce(max(l.generation), 0) FROM public.deletion_ledger l
  WHERE l.tenant_id::text = cortex_policy.setting('tenant_id') AND cortex_policy.setting('principal_id') IS NOT NULL
$$;

-- Answers only "is this content suppressed for this target?" so agents can never enumerate
-- suppression hashes or shingles. Same semantics as @cortex/kernel matchesSuppression().
CREATE OR REPLACE FUNCTION cortex_policy.is_content_suppressed(p_content_hash text, p_shingles text[], p_target jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_tenant text := cortex_policy.setting('tenant_id'); v_shingles text[];
BEGIN
  IF v_tenant IS NULL OR cortex_policy.setting('principal_id') IS NULL OR p_target->>'tenant_id' IS DISTINCT FROM v_tenant THEN
    RAISE EXCEPTION 'Suppression check requires the authenticated tenant' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(array_agg(DISTINCT x), '{}') INTO v_shingles FROM unnest(coalesce(p_shingles, '{}')) x;
  RETURN EXISTS (
    SELECT FROM public.suppressions s
    WHERE s.tenant_id::text = v_tenant AND s.kind = 'content'
      AND (s.scope IS NULL OR cortex_policy.scope_covers(s.scope, p_target))
      AND (s.value = p_content_hash OR (cardinality(v_shingles) > 0
        AND s.id IN (SELECT ss.suppression_id FROM public.suppression_shingles ss
          WHERE ss.tenant_id = s.tenant_id AND ss.shingle = ANY(v_shingles))
        AND cortex_policy.jaccard(v_shingles, s.shingles) >= 0.6)));
END $$;

-- Version payloads stay admin-only; this returns history only for memories the caller may read.
CREATE OR REPLACE FUNCTION cortex_policy.visible_history(p_ids uuid[])
RETURNS TABLE (memory_id uuid, version integer, payload jsonb, valid_from timestamptz, valid_until timestamptz,
  recorded_at timestamptz, invalidated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT v.memory_id, v.version, coalesce(p.payload, v.snapshot), v.valid_from, v.valid_until, v.recorded_at, v.invalidated_at
  FROM public.memories m
  JOIN public.memory_versions v ON v.tenant_id = m.tenant_id AND v.memory_id = m.id
  LEFT JOIN public.memory_version_payloads p ON p.tenant_id = v.tenant_id AND p.memory_id = v.memory_id AND p.version = v.version
  WHERE m.id = ANY(p_ids) AND (m.status <> 'forgotten' OR cortex_policy.admin()) AND cortex_policy.memory_readable(m)
  ORDER BY v.memory_id, v.version
$$;

-- Opens (or reuses) a human review on a memory the caller can read but not revise.
CREATE OR REPLACE FUNCTION cortex_policy.flag_memory_for_review(p_memory_id uuid, p_reason text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE m public.memories; v_review uuid;
BEGIN
  SELECT * INTO m FROM public.memories WHERE id = p_memory_id FOR UPDATE;
  IF NOT FOUND OR m.status = 'forgotten' OR NOT cortex_policy.memory_readable(m) THEN
    RAISE EXCEPTION 'Memory not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT cortex_policy.admin() AND NOT cortex_policy.active_install(true) THEN
    RAISE EXCEPTION 'Install may not flag memories' USING ERRCODE = '42501';
  END IF;
  SELECT r.id INTO v_review FROM public.review_items r
    WHERE r.tenant_id = m.tenant_id AND r.memory_id = m.id AND r.state = 'open' ORDER BY r.created_at LIMIT 1;
  IF v_review IS NULL THEN
    INSERT INTO public.review_items (tenant_id, memory_id, reason, target_scope)
      VALUES (m.tenant_id, m.id, left(coalesce(nullif(btrim(p_reason), ''), 'Flagged for review'), 500), m.scope_kind)
      RETURNING id INTO v_review;
  END IF;
  INSERT INTO public.memory_events (tenant_id, memory_id, event_type, principal_id, payload)
    VALUES (m.tenant_id, m.id, 'flagged', cortex_policy.setting('principal_id'),
      jsonb_build_object('review_id', v_review, 'agent_kind', cortex_policy.setting('agent_kind')));
  RETURN v_review;
END $$;

-- Applies a reinforcement computed by @cortex/kernel computeReinforcementUpdate() to a memory the
-- caller can read. Bounds keep this from being used to set arbitrary cognitive state.
CREATE OR REPLACE FUNCTION cortex_policy.apply_memory_feedback(p_memory_id uuid, p_signal text,
  p_strength double precision, p_stability double precision, p_confidence double precision, p_reason text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE m public.memories; v_review uuid;
BEGIN
  IF p_signal NOT IN ('used_id','corroborated','human_confirmed','wrong_id') THEN
    RAISE EXCEPTION 'Unknown reinforcement signal' USING ERRCODE = '22023';
  END IF;
  IF p_signal = 'human_confirmed' AND NOT cortex_policy.admin() THEN
    RAISE EXCEPTION 'Only a human may confirm a memory' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.memories WHERE id = p_memory_id FOR UPDATE;
  IF NOT FOUND OR m.status NOT IN ('active','dormant','pending_review') OR NOT cortex_policy.memory_readable(m) THEN
    RAISE EXCEPTION 'Memory not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT cortex_policy.admin() AND NOT cortex_policy.active_install(true) THEN
    RAISE EXCEPTION 'Install may not reinforce memories' USING ERRCODE = '42501';
  END IF;
  IF p_strength NOT BETWEEN greatest(0, m.strength - 0.25 - 1e-9) AND least(1, m.strength + 0.28 + 1e-9)
    OR p_stability NOT BETWEEN greatest(0.1, m.stability_days * 0.69) AND least(3650, m.stability_days * 2.01)
    OR p_confidence NOT BETWEEN greatest(0, m.confidence - 0.25 - 1e-9) AND m.confidence + 1e-9 THEN
    RAISE EXCEPTION 'Reinforcement outside permitted bounds' USING ERRCODE = '22023';
  END IF;
  UPDATE public.memories SET strength = p_strength, stability_days = p_stability, confidence = p_confidence,
      reinforcement_count = reinforcement_count + CASE WHEN p_signal = 'wrong_id' THEN 0 ELSE 1 END,
      retrieval_count = retrieval_count + CASE WHEN p_signal = 'used_id' THEN 1 ELSE 0 END,
      last_reinforced_at = clock_timestamp(),
      status = CASE WHEN p_signal <> 'wrong_id' AND status = 'dormant' THEN 'active' ELSE status END
    WHERE id = m.id;
  INSERT INTO public.memory_events (tenant_id, memory_id, event_type, principal_id, payload)
    VALUES (m.tenant_id, m.id, 'reinforced', cortex_policy.setting('principal_id'), jsonb_build_object('signal', p_signal,
      'strength_delta', p_strength - m.strength, 'agent_kind', cortex_policy.setting('agent_kind')));
  IF p_signal = 'wrong_id' THEN
    v_review := cortex_policy.flag_memory_for_review(m.id, p_reason);
  END IF;
  RETURN v_review;
END $$;

-- Executes one forget inside the caller's forget boundary (@cortex/kernel inForgetBoundary()).
-- Writes the ledger and suppressions, tombstones the memory and erases every derived copy of its
-- text while preserving identities, hashes and bi-temporal audit stamps.
CREATE OR REPLACE FUNCTION cortex_policy.record_scoped_forget(p_memory_id uuid, p_reason text, p_shingles text[],
  p_purge_sources boolean, p_receipt_id uuid)
RETURNS bigint LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  m public.memories;
  v_admin boolean := cortex_policy.admin();
  v_principal text := cortex_policy.setting('principal_id');
  v_scope jsonb; v_generation bigint; v_suppression uuid; v_shingles text[]; v_entities uuid[];
BEGIN
  IF v_principal IS NULL OR cortex_policy.setting('tenant_id') IS NULL THEN
    RAISE EXCEPTION 'Forget requires an authenticated principal' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'Reason required' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO m FROM public.memories WHERE id = p_memory_id AND tenant_id::text = cortex_policy.setting('tenant_id') FOR UPDATE;
  IF NOT FOUND OR m.status = 'forgotten' OR NOT cortex_policy.memory_readable(m) THEN
    RAISE EXCEPTION 'Memory not found or not writable' USING ERRCODE = 'P0002';
  END IF;
  IF NOT v_admin AND (NOT cortex_policy.active_install(true) OR NOT cortex_policy.authorized_target(m.scope_kind)
      OR (m.scope_kind = 'session' AND cortex_policy.setting('session_id') IS NULL)) THEN
    RAISE EXCEPTION 'Memory not found or not writable' USING ERRCODE = 'P0002';
  END IF;

  v_scope := jsonb_build_object('tenant_id', m.tenant_id, 'workspace', m.workspace, 'project_id', m.project_id,
    'session_id', m.session_id, 'agent_kind', m.agent_kind, 'scope_kind', m.scope_kind);
  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_shingles FROM unnest(coalesce(p_shingles, '{}')) x;

  INSERT INTO public.deletion_ledger (tenant_id, target_memory_id, content_hash, shingles, scope, reason, purged_at, receipt_id, actor)
    VALUES (m.tenant_id, m.id, m.content_hash, v_shingles, v_scope, p_reason,
      CASE WHEN p_purge_sources THEN clock_timestamp() END, p_receipt_id, v_principal)
    RETURNING generation INTO v_generation;
  INSERT INTO public.suppressions (tenant_id, kind, value, shingles, scope, reason, deletion_generation)
    VALUES (m.tenant_id, 'content', m.content_hash, v_shingles, v_scope, p_reason, v_generation)
    RETURNING id INTO v_suppression;
  INSERT INTO public.suppression_shingles (tenant_id, shingle, suppression_id)
    SELECT m.tenant_id, x, v_suppression FROM unnest(v_shingles) x;
  INSERT INTO public.suppressions (tenant_id, kind, value, shingles, scope, reason, deletion_generation)
    VALUES (m.tenant_id, 'memory', m.id::text, '{}', v_scope, p_reason, v_generation);

  UPDATE public.memories SET status = 'forgotten', deletion_generation = v_generation, pinned = false, is_user_rule = false
    WHERE id = m.id;

  IF p_purge_sources THEN
    DELETE FROM public.memory_sources WHERE tenant_id = m.tenant_id AND memory_id = m.id;
  ELSE
    UPDATE public.memory_sources SET quote = NULL, quote_attested = false WHERE tenant_id = m.tenant_id AND memory_id = m.id;
  END IF;
  UPDATE public.review_items SET state = 'resolved', decision = coalesce(decision, 'reject'), resolved_by = v_principal,
      resolved_at = clock_timestamp(), resolution_note = 'Forgotten (generation ' || v_generation || ')'
    WHERE tenant_id = m.tenant_id AND memory_id = m.id AND state = 'open';
  UPDATE public.review_items SET proposed_content = NULL WHERE tenant_id = m.tenant_id AND memory_id = m.id;
  UPDATE public.conflicts SET state = 'resolved', resolved_by = v_principal, resolved_at = clock_timestamp(),
      resolution = jsonb_build_object('action', 'forgotten', 'generation', v_generation)::text
    WHERE tenant_id = m.tenant_id AND (memory_a_id = m.id OR memory_b_id = m.id) AND state = 'open';
  UPDATE public.prospective_items SET resolved_at = coalesce(resolved_at, clock_timestamp()), trigger_terms = '{}', trigger_paths = '{}'
    WHERE tenant_id = m.tenant_id AND memory_id = m.id;

  DELETE FROM public.edges WHERE tenant_id = m.tenant_id AND evidence_memory_id = m.id;
  WITH unlinked AS (DELETE FROM public.memory_entities WHERE tenant_id = m.tenant_id AND memory_id = m.id RETURNING entity_id)
    SELECT coalesce(array_agg(DISTINCT entity_id), '{}') INTO v_entities FROM unlinked;
  DELETE FROM public.entities e WHERE e.tenant_id = m.tenant_id AND e.id = ANY(v_entities)
    AND NOT EXISTS (SELECT FROM public.memory_entities me WHERE me.tenant_id = e.tenant_id AND me.entity_id = e.id)
    AND NOT EXISTS (SELECT FROM public.edges g WHERE g.tenant_id = e.tenant_id AND (g.subject_id = e.id OR g.object_id = e.id));

  -- Cards may quote the memory: drop its bullets, blank the rendered text and queue a rebuild.
  INSERT INTO public.jobs (tenant_id, kind, payload, deletion_generation_at_enqueue)
    SELECT mm.tenant_id, 'refresh_card', jsonb_build_object('card_id', mm.id), v_generation
    FROM public.mental_models mm WHERE mm.tenant_id = m.tenant_id AND m.id = ANY(mm.cited_memory_ids);
  UPDATE public.mental_models mm SET cited_memory_ids = array_remove(mm.cited_memory_ids, m.id), markdown = '',
      version = mm.version + 1, refreshed_at = clock_timestamp(),
      card = jsonb_build_object('subtitle', mm.card->'subtitle', 'confidence', mm.card->'confidence', 'stale', true,
        'summary', 'Refresh pending: a cited memory was forgotten.',
        'sections', coalesce((SELECT jsonb_agg(jsonb_build_object('heading', sec->'heading', 'bullets',
            coalesce((SELECT jsonb_agg(b) FROM jsonb_array_elements(coalesce(sec->'bullets', '[]')) b
              WHERE NOT coalesce(b->'cited_ids', '[]') ? m.id::text), '[]')))
          FROM jsonb_array_elements(coalesce(mm.card->'sections', '[]')) sec), '[]'))
    WHERE mm.tenant_id = m.tenant_id AND m.id = ANY(mm.cited_memory_ids);

  DELETE FROM public.training_telemetry WHERE tenant_id = m.tenant_id
    AND (input_payload->>'memory_id' = m.id::text OR coalesce(input_payload->'memory_ids', '[]') ? m.id::text);
  DELETE FROM public.claim_evidence WHERE tenant_id = m.tenant_id
    AND (memory_id = m.id OR claim_id IN (SELECT c.id FROM public.research_claims c WHERE c.tenant_id = m.tenant_id AND c.memory_id = m.id));
  DELETE FROM public.research_claims WHERE tenant_id = m.tenant_id AND memory_id = m.id;
  UPDATE public.learning_attempts SET response = '' WHERE tenant_id = m.tenant_id AND memory_id = m.id;
  UPDATE public.activity_log SET detail = NULL WHERE tenant_id = m.tenant_id AND memory_id = m.id;
  UPDATE public.memory_events SET payload = '{}' WHERE tenant_id = m.tenant_id AND memory_id = m.id;
  INSERT INTO public.memory_events (tenant_id, memory_id, event_type, principal_id, payload)
    VALUES (m.tenant_id, m.id, 'forgotten', v_principal, jsonb_build_object('generation', v_generation,
      'receipt_id', p_receipt_id, 'sources_purged', p_purge_sources));
  DELETE FROM public.vault_outbox WHERE tenant_id = m.tenant_id AND memory_id = m.id AND operation = 'upsert' AND processed_at IS NULL;
  INSERT INTO public.vault_outbox (tenant_id, memory_id, operation, path)
    VALUES (m.tenant_id, m.id, 'delete', '90-Memory/' || m.workspace || '/' || m.id || '.md');
  RETURN v_generation;
END $$;

-- Quarantined rows fail every SELECT policy, so an RLS-bound UPDATE could never hide them.
CREATE OR REPLACE FUNCTION cortex_policy.quarantine_install_memories(p_install uuid)
RETURNS integer LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_count integer;
BEGIN
  IF NOT cortex_policy.admin() OR cortex_policy.setting('principal_id') IS NULL THEN
    RAISE EXCEPTION 'Quarantine requires a human admin' USING ERRCODE = '42501';
  END IF;
  UPDATE public.memories m SET visibility = 'quarantined'
    WHERE m.tenant_id::text = cortex_policy.setting('tenant_id') AND m.agent_install_id = p_install
      AND m.visibility = 'visible' AND m.status <> 'forgotten' AND cortex_policy.member(m.workspace);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

-- Resolves a project by canonical identity: .cortex.json slug, then git remote HMAC key, then
-- root-commit key. Folder names are never identities. Agents cannot otherwise see isolated
-- projects or register projects, so registration happens here for live installs only.
CREATE OR REPLACE FUNCTION cortex_policy.resolve_project(p_ref text, p_keys text[], p_create jsonb)
RETURNS TABLE (id uuid, tenant_id uuid, workspace text, slug text, name text, project_key text, isolated boolean,
  git_remote text, created_at timestamptz, resolved_by text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid; v_ws text := cortex_policy.setting('workspace'); v_admin boolean := cortex_policy.admin();
  p public.projects; v_by text; v_key text; v_slug text; v_n integer := 1;
BEGIN
  v_tenant := cortex_policy.setting('tenant_id')::uuid;
  IF v_tenant IS NULL OR cortex_policy.setting('principal_id') IS NULL OR v_ws IS NULL OR NOT cortex_policy.member(v_ws) THEN
    RAISE EXCEPTION 'Workspace not permitted' USING ERRCODE = '42501';
  END IF;
  IF NOT v_admin AND NOT cortex_policy.active_install(false) THEN
    RAISE EXCEPTION 'Install not permitted in workspace' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_ref, '') <> '' THEN
    SELECT pr.* INTO p FROM public.projects pr WHERE pr.tenant_id = v_tenant AND pr.workspace = v_ws
      AND (pr.id::text = p_ref OR pr.slug = p_ref) ORDER BY (pr.id::text = p_ref) DESC LIMIT 1;
    IF NOT FOUND THEN
      SELECT pr.* INTO p FROM public.project_aliases a JOIN public.projects pr ON pr.tenant_id = a.tenant_id AND pr.id = a.project_id
        WHERE a.tenant_id = v_tenant AND a.workspace = v_ws AND a.alias = p_ref LIMIT 1;
    END IF;
    IF p.id IS NOT NULL THEN v_by := 'cortex_json'; END IF;
  END IF;
  IF p.id IS NULL THEN
    FOREACH v_key IN ARRAY coalesce(p_keys, '{}') LOOP
      SELECT pr.* INTO p FROM public.projects pr WHERE pr.tenant_id = v_tenant AND pr.workspace = v_ws
        AND (pr.project_key = v_key OR EXISTS (SELECT FROM public.project_aliases a WHERE a.tenant_id = pr.tenant_id
          AND a.workspace = pr.workspace AND a.project_id = pr.id AND a.alias = v_key)) LIMIT 1;
      IF p.id IS NOT NULL THEN
        v_by := CASE WHEN v_key LIKE 'git:%' THEN 'git_remote' WHEN v_key LIKE 'root:%' THEN 'root_commit' ELSE 'project_key' END;
        EXIT;
      END IF;
    END LOOP;
  END IF;
  IF p.id IS NULL AND p_create IS NOT NULL THEN
    IF NOT v_admin AND NOT cortex_policy.active_install(true) THEN
      RAISE EXCEPTION 'Install may not register projects' USING ERRCODE = '42501';
    END IF;
    INSERT INTO public.workspaces (tenant_id, slug, name) VALUES (v_tenant, v_ws, v_ws) ON CONFLICT DO NOTHING;
    v_slug := p_create->>'slug';
    WHILE EXISTS (SELECT FROM public.projects pr WHERE pr.tenant_id = v_tenant AND pr.workspace = v_ws AND pr.slug = v_slug)
      OR EXISTS (SELECT FROM public.project_aliases a WHERE a.tenant_id = v_tenant AND a.workspace = v_ws AND a.alias = v_slug) LOOP
      v_n := v_n + 1;
      v_slug := (p_create->>'slug') || '-' || v_n;
    END LOOP;
    INSERT INTO public.projects (tenant_id, workspace, slug, name, project_key, isolated, git_remote)
      VALUES (v_tenant, v_ws, v_slug, p_create->>'name', p_create->>'project_key',
        v_admin AND coalesce((p_create->>'isolated')::boolean, false), p_create->>'git_remote')
      ON CONFLICT (tenant_id, workspace, project_key) DO NOTHING
      RETURNING * INTO p;
    IF p.id IS NULL THEN
      SELECT pr.* INTO p FROM public.projects pr WHERE pr.tenant_id = v_tenant AND pr.workspace = v_ws
        AND pr.project_key = p_create->>'project_key';
      v_by := 'project_key';
    ELSE
      INSERT INTO public.project_aliases (tenant_id, workspace, project_id, alias)
        SELECT v_tenant, v_ws, p.id, a FROM jsonb_array_elements_text(coalesce(p_create->'aliases', '[]')) a
        ON CONFLICT DO NOTHING;
      v_by := 'created';
    END IF;
  END IF;
  IF p.id IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT p.id, p.tenant_id, p.workspace, p.slug, p.name, p.project_key, p.isolated, p.git_remote, p.created_at, v_by;
END $$;

-- Cognitive counters and embeddings are not revisions of the remembered fact: they keep the
-- version, the transaction-time stamp and the audit log unchanged so expected_version stays stable.
CREATE OR REPLACE FUNCTION cortex_version_stamp() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE derived text[] := ARRAY['embedding','strength','stability_days','confidence','retrieval_count',
  'reinforcement_count','last_reinforced_at','updated_at','recorded_at','version','tsv_simple','tsv_english','valid_range'];
BEGIN
  IF TG_OP = 'INSERT' THEN NEW.version := 1;
  ELSE
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.id <> OLD.id THEN
      RAISE EXCEPTION 'Memory identity is immutable';
    END IF;
    IF OLD.status = 'forgotten' AND NEW.status <> 'forgotten' THEN
      RAISE EXCEPTION 'Forgotten memory cannot be reactivated';
    END IF;
    IF (to_jsonb(NEW) - derived) = (to_jsonb(OLD) - derived) THEN
      NEW.version := OLD.version;
      NEW.recorded_at := OLD.recorded_at;
      NEW.updated_at := clock_timestamp();
      RETURN NEW;
    END IF;
    NEW.version := OLD.version + 1;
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

CREATE OR REPLACE FUNCTION cortex_record_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.version = OLD.version THEN RETURN NULL; END IF;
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

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cortex_policy FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA cortex_policy TO cortex_app;
COMMIT;

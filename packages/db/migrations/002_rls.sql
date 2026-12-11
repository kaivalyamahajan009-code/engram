BEGIN;
SET LOCAL search_path = public, extensions;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'cortex_app') THEN
    CREATE ROLE cortex_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'cortex_app' AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR rolinherit))
     OR EXISTS (SELECT FROM pg_auth_members WHERE member = 'cortex_app'::regrole) THEN
    RAISE EXCEPTION 'cortex_app must be an unprivileged runtime role';
  END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS cortex_policy;
REVOKE ALL ON SCHEMA cortex_policy FROM PUBLIC;
GRANT USAGE ON SCHEMA cortex_policy, public, extensions TO cortex_app;

-- The authenticated server sets these GUCs with set_config(..., true) inside each transaction.
-- Only the trusted server may open a connection or SET ROLE cortex_app.
CREATE OR REPLACE FUNCTION cortex_policy.setting(key text) RETURNS text
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.' || key, true), '') $$;
CREATE OR REPLACE FUNCTION cortex_policy.tenant(t uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT t::text = cortex_policy.setting('tenant_id') AND cortex_policy.setting('principal_id') IS NOT NULL
$$;
CREATE OR REPLACE FUNCTION cortex_policy.admin() RETURNS boolean
LANGUAGE sql STABLE AS $$ SELECT coalesce(cortex_policy.setting('is_human_admin') = 'true', false) $$;
CREATE OR REPLACE FUNCTION cortex_policy.member(w text) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE permitted jsonb;
BEGIN
  permitted := cortex_policy.setting('allowed_workspaces')::jsonb;
  RETURN coalesce(jsonb_typeof(permitted) = 'array' AND (permitted ? w OR permitted ? '*'),false);
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END $$;
CREATE OR REPLACE FUNCTION cortex_policy.project(w text,p uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT w = cortex_policy.setting('workspace') AND cortex_policy.member(w)
    AND p::text = cortex_policy.setting('project_id')
$$;
CREATE OR REPLACE FUNCTION cortex_policy.isolated() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT isolated FROM public.projects
    WHERE cortex_policy.tenant(tenant_id) AND cortex_policy.project(workspace,id)), true)
$$;
CREATE OR REPLACE FUNCTION cortex_policy.scope_visible(k text,w text,p uuid,s uuid,a text,shared_session boolean DEFAULT false)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT cortex_policy.member(cortex_policy.setting('workspace')) AND CASE k
    WHEN 'global' THEN true
    WHEN 'workspace' THEN w = cortex_policy.setting('workspace') AND NOT cortex_policy.isolated()
    WHEN 'project' THEN cortex_policy.project(w,p)
    WHEN 'agent_private' THEN cortex_policy.project(w,p) AND a = cortex_policy.setting('agent_kind')
    WHEN 'session' THEN cortex_policy.project(w,p) AND (shared_session OR s::text = cortex_policy.setting('session_id'))
    ELSE false END
$$;
CREATE OR REPLACE FUNCTION cortex_policy.scope_rank(k text) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT CASE k WHEN 'session' THEN 0 WHEN 'agent_private' THEN 1
  WHEN 'project' THEN 1 WHEN 'workspace' THEN 2 WHEN 'global' THEN 3 END $$;
CREATE OR REPLACE FUNCTION cortex_policy.authorized_target(k text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT (k NOT IN ('workspace','global') OR NOT cortex_policy.isolated()) AND
    (cortex_policy.admin() OR EXISTS (SELECT FROM public.agent_installs i
      WHERE cortex_policy.tenant(i.tenant_id) AND i.id::text = cortex_policy.setting('agent_install_id')
        AND i.agent_kind = cortex_policy.setting('agent_kind') AND i.revoked_at IS NULL AND i.quarantined_at IS NULL
        AND (cortex_policy.setting('workspace') = ANY(i.allowed_workspaces) OR '*' = ANY(i.allowed_workspaces))
        AND cortex_policy.scope_rank(k) <= cortex_policy.scope_rank(i.max_write_scope)
        AND (i.max_write_scope <> 'agent_private' OR k IN ('session','agent_private'))
        AND (i.trust_level <> 'external' OR k = 'session')))
$$;

CREATE OR REPLACE FUNCTION cortex_policy.memory_writable(m public.memories) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT cortex_policy.tenant(m.tenant_id) AND cortex_policy.authorized_target(m.scope_kind)
    AND cortex_policy.member(m.workspace) AND m.workspace = cortex_policy.setting('workspace')
    AND (m.project_id IS NULL OR cortex_policy.project(m.workspace,m.project_id))
    AND cortex_policy.scope_visible(m.scope_kind,m.workspace,m.project_id,m.session_id,m.agent_kind,cortex_policy.admin())
    AND (m.target_scope IS NULL OR cortex_policy.authorized_target(m.target_scope))
    AND (cortex_policy.admin() OR (
      m.agent_install_id::text = cortex_policy.setting('agent_install_id') AND m.agent_kind = cortex_policy.setting('agent_kind')
      AND m.trust_level <> 'human' AND EXISTS (SELECT FROM public.agent_installs i WHERE i.id = m.agent_install_id
        AND i.tenant_id = m.tenant_id AND i.trust_level = m.trust_level)
      AND m.session_id::text = cortex_policy.setting('session_id')
      AND NOT m.pinned AND m.visibility = 'visible' AND m.scope_kind IN ('session','project','agent_private')
      AND (m.status = 'pending_review' OR (m.target_scope IS NULL AND m.review_reason IS NULL
        AND m.kind NOT IN ('preference','personal-fact','goal','conclusion','learning-preference','demonstrated-skill')))
      AND (m.status <> 'pending_review' OR m.scope_kind = 'session')))
$$;

CREATE OR REPLACE FUNCTION cortex_policy.guard_agent_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'cortex_app' AND NOT cortex_policy.admin() AND
    (OLD.status = 'pending_review' AND NEW.status NOT IN ('pending_review','forgotten','invalidated')
     OR OLD.scope_kind <> NEW.scope_kind OR OLD.kind <> NEW.kind
     OR OLD.project_id IS DISTINCT FROM NEW.project_id OR OLD.workspace <> NEW.workspace
     OR OLD.session_id IS DISTINCT FROM NEW.session_id OR OLD.agent_install_id IS DISTINCT FROM NEW.agent_install_id) THEN
    RAISE EXCEPTION 'Revision requires human review';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER memories_guard_agent_revision BEFORE UPDATE ON memories
  FOR EACH ROW EXECUTE FUNCTION cortex_policy.guard_agent_revision();

-- Each policy below has a mandatory tenant/principal predicate. Related data checks
-- run as the invoker, so the referenced memory's SELECT policy also applies.
DO $$
DECLARE tbl text; api_role text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'tenants', 'workspaces', 'projects', 'project_aliases', 'agent_installs', 'sessions', 'client_ops', 'memories', 'memory_versions',
    'memory_version_payloads', 'memory_sources', 'memory_events', 'entities', 'memory_entities', 'edges', 'mental_models', 'prospective_items', 'review_items',
    'conflicts', 'suppressions', 'suppression_shingles', 'deletion_ledger', 'jobs', 'operations', 'recall_log', 'vault_outbox',
    'training_telemetry', 'learning_concepts', 'learning_attempts', 'research_claims', 'claim_evidence'
  ] LOOP
    IF (SELECT relowner = 'cortex_app'::regrole FROM pg_class WHERE oid = format('public.%I',tbl)::regclass) THEN
      RAISE EXCEPTION 'Runtime role owns table %', tbl;
    END IF;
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

DROP POLICY IF EXISTS cortex_select ON tenants;
CREATE POLICY cortex_select ON tenants FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_update ON tenants;
CREATE POLICY cortex_update ON tenants FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(id) AND (cortex_policy.admin()))
  WITH CHECK (cortex_policy.tenant(id) AND (cortex_policy.admin()));
GRANT SELECT, UPDATE ON tenants TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON workspaces;
CREATE POLICY cortex_select ON workspaces FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.member(slug)));
DROP POLICY IF EXISTS cortex_insert ON workspaces;
CREATE POLICY cortex_insert ON workspaces FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_update ON workspaces;
CREATE POLICY cortex_update ON workspaces FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_delete ON workspaces;
CREATE POLICY cortex_delete ON workspaces FOR DELETE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT, INSERT, UPDATE, DELETE ON workspaces TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON projects;
CREATE POLICY cortex_select ON projects FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.member(workspace) AND (cortex_policy.admin() OR (workspace = cortex_policy.setting('workspace') AND (NOT isolated OR id::text = cortex_policy.setting('project_id'))))));
DROP POLICY IF EXISTS cortex_insert ON projects;
CREATE POLICY cortex_insert ON projects FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)));
DROP POLICY IF EXISTS cortex_update ON projects;
CREATE POLICY cortex_update ON projects FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)));
GRANT SELECT, INSERT, UPDATE ON projects TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON project_aliases;
CREATE POLICY cortex_select ON project_aliases FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.projects p WHERE p.id = project_id)));
DROP POLICY IF EXISTS cortex_insert ON project_aliases;
CREATE POLICY cortex_insert ON project_aliases FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)));
DROP POLICY IF EXISTS cortex_update ON project_aliases;
CREATE POLICY cortex_update ON project_aliases FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)));
GRANT SELECT, INSERT, UPDATE ON project_aliases TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON agent_installs;
CREATE POLICY cortex_select ON agent_installs FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() OR id::text = cortex_policy.setting('agent_install_id')));
DROP POLICY IF EXISTS cortex_insert ON agent_installs;
CREATE POLICY cortex_insert ON agent_installs FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_update ON agent_installs;
CREATE POLICY cortex_update ON agent_installs FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT (id,tenant_id,label,machine_name,agent_kind,trust_level,max_write_scope,allowed_workspaces,revoked_at,quarantined_at,created_at), INSERT, UPDATE ON agent_installs TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON sessions;
CREATE POLICY cortex_select ON sessions FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.project(workspace,project_id) AND (cortex_policy.admin() OR principal_id = cortex_policy.setting('principal_id'))));
DROP POLICY IF EXISTS cortex_insert ON sessions;
CREATE POLICY cortex_insert ON sessions FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.project(workspace,project_id) AND (cortex_policy.admin() OR principal_id = cortex_policy.setting('principal_id')) AND (cortex_policy.admin() OR agent_install_id::text = cortex_policy.setting('agent_install_id'))));
GRANT SELECT, INSERT ON sessions TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON client_ops;
CREATE POLICY cortex_select ON client_ops FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (principal_id = cortex_policy.setting('principal_id') AND cortex_policy.member(workspace) AND workspace = cortex_policy.setting('workspace') AND project_id::text IS NOT DISTINCT FROM cortex_policy.setting('project_id') AND session_id::text IS NOT DISTINCT FROM cortex_policy.setting('session_id')));
DROP POLICY IF EXISTS cortex_insert ON client_ops;
CREATE POLICY cortex_insert ON client_ops FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (principal_id = cortex_policy.setting('principal_id') AND cortex_policy.member(workspace) AND workspace = cortex_policy.setting('workspace') AND project_id::text IS NOT DISTINCT FROM cortex_policy.setting('project_id') AND session_id::text IS NOT DISTINCT FROM cortex_policy.setting('session_id')));
DROP POLICY IF EXISTS cortex_update ON client_ops;
CREATE POLICY cortex_update ON client_ops FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (principal_id = cortex_policy.setting('principal_id') AND cortex_policy.member(workspace) AND workspace = cortex_policy.setting('workspace') AND project_id::text IS NOT DISTINCT FROM cortex_policy.setting('project_id') AND session_id::text IS NOT DISTINCT FROM cortex_policy.setting('session_id')))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (principal_id = cortex_policy.setting('principal_id') AND cortex_policy.member(workspace) AND workspace = cortex_policy.setting('workspace') AND project_id::text IS NOT DISTINCT FROM cortex_policy.setting('project_id') AND session_id::text IS NOT DISTINCT FROM cortex_policy.setting('session_id')));
GRANT SELECT, INSERT, UPDATE ON client_ops TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON memories;
CREATE POLICY cortex_select ON memories FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (visibility = 'visible' AND cortex_policy.scope_visible(scope_kind,workspace,project_id,session_id,agent_kind,
    cortex_policy.admin() OR (agent_install_id IS NULL AND trust_level IN ('human','observed')))
    AND (status <> 'pending_review' OR cortex_policy.admin() OR (cortex_policy.project(workspace,project_id) AND session_id::text = cortex_policy.setting('session_id')))
    AND (status NOT IN ('forgotten','rejected') OR cortex_policy.admin())));
DROP POLICY IF EXISTS cortex_insert ON memories;
CREATE POLICY cortex_insert ON memories FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.memory_writable(memories)));
DROP POLICY IF EXISTS cortex_update ON memories;
CREATE POLICY cortex_update ON memories FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.memory_writable(memories)))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.memory_writable(memories)));
GRANT SELECT, INSERT, UPDATE ON memories TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON memory_versions;
CREATE POLICY cortex_select ON memory_versions FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)));
GRANT SELECT ON memory_versions TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON memory_version_payloads;
CREATE POLICY cortex_select ON memory_version_payloads FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND cortex_policy.admin() AND EXISTS
    (SELECT FROM public.memories m WHERE m.id = memory_version_payloads.memory_id AND m.status <> 'forgotten'));
GRANT SELECT ON memory_version_payloads TO cortex_app;

CREATE OR REPLACE FUNCTION cortex_policy.memory_history(requested_id uuid)
RETURNS SETOF public.memory_versions LANGUAGE sql STABLE AS $$
  SELECT v.id, v.tenant_id, v.memory_id, v.version, coalesce(p.payload,v.snapshot), v.valid_from, v.valid_until, v.recorded_at, v.invalidated_at
  FROM public.memory_versions v LEFT JOIN public.memory_version_payloads p USING (tenant_id,memory_id,version)
  WHERE v.memory_id = requested_id ORDER BY v.version
$$;

DROP POLICY IF EXISTS cortex_select ON memory_sources;
CREATE POLICY cortex_select ON memory_sources FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.scope_visible(scope_kind,workspace,project_id,session_id,agent_kind) AND EXISTS
    (SELECT FROM public.memories m WHERE m.id = memory_sources.memory_id AND (cortex_policy.project(memory_sources.workspace,memory_sources.project_id)
      OR (memory_sources.scope_kind = 'workspace' AND m.scope_kind = 'workspace' AND m.workspace = memory_sources.workspace)))));
DROP POLICY IF EXISTS cortex_insert ON memory_sources;
CREATE POLICY cortex_insert ON memory_sources FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id AND cortex_policy.memory_writable(m)) AND cortex_policy.project(workspace,project_id) AND (cortex_policy.admin() OR (scope_kind = 'session' AND session_id::text = cortex_policy.setting('session_id') AND NOT quote_attested))));
DROP POLICY IF EXISTS cortex_delete ON memory_sources;
CREATE POLICY cortex_delete ON memory_sources FOR DELETE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)));
GRANT SELECT, INSERT, DELETE ON memory_sources TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON memory_events;
CREATE POLICY cortex_select ON memory_events FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)));
DROP POLICY IF EXISTS cortex_insert ON memory_events;
CREATE POLICY cortex_insert ON memory_events FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id AND cortex_policy.memory_writable(m)) AND principal_id = cortex_policy.setting('principal_id')));
GRANT SELECT, INSERT ON memory_events TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON entities;
CREATE POLICY cortex_select ON entities FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND ((cortex_policy.project(workspace,project_id) OR (cortex_policy.admin() AND cortex_policy.member(workspace))) AND (cortex_policy.admin() OR EXISTS (SELECT FROM public.memory_entities me WHERE me.entity_id = entities.id))));
DROP POLICY IF EXISTS cortex_insert ON entities;
CREATE POLICY cortex_insert ON entities FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)));
DROP POLICY IF EXISTS cortex_update ON entities;
CREATE POLICY cortex_update ON entities FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)));
GRANT SELECT, INSERT, UPDATE ON entities TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON memory_entities;
CREATE POLICY cortex_select ON memory_entities FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)));
DROP POLICY IF EXISTS cortex_insert ON memory_entities;
CREATE POLICY cortex_insert ON memory_entities FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)));
GRANT SELECT, INSERT ON memory_entities TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON edges;
CREATE POLICY cortex_select ON edges FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = evidence_memory_id) AND EXISTS (SELECT FROM public.entities e WHERE e.id = subject_id) AND EXISTS (SELECT FROM public.entities e WHERE e.id = object_id)));
DROP POLICY IF EXISTS cortex_insert ON edges;
CREATE POLICY cortex_insert ON edges FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_update ON edges;
CREATE POLICY cortex_update ON edges FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT, INSERT, UPDATE ON edges TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON mental_models;
CREATE POLICY cortex_select ON mental_models FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (((cortex_policy.project(workspace,project_id)) OR (project_id IS NULL AND cortex_policy.member(workspace) AND workspace = cortex_policy.setting('workspace') AND NOT cortex_policy.isolated())) AND (cortex_policy.admin() OR (cardinality(cited_memory_ids) > 0 AND NOT EXISTS (SELECT FROM unnest(cited_memory_ids) AS c(id) WHERE NOT EXISTS (SELECT FROM public.memories m WHERE m.id = c.id))))));
DROP POLICY IF EXISTS cortex_insert ON mental_models;
CREATE POLICY cortex_insert ON mental_models FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)));
DROP POLICY IF EXISTS cortex_update ON mental_models;
CREATE POLICY cortex_update ON mental_models FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.member(workspace)));
GRANT SELECT, INSERT, UPDATE ON mental_models TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON prospective_items;
CREATE POLICY cortex_select ON prospective_items FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)));
DROP POLICY IF EXISTS cortex_insert ON prospective_items;
CREATE POLICY cortex_insert ON prospective_items FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id AND cortex_policy.memory_writable(m))));
DROP POLICY IF EXISTS cortex_update ON prospective_items;
CREATE POLICY cortex_update ON prospective_items FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id AND cortex_policy.memory_writable(m))))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id AND cortex_policy.memory_writable(m))));
GRANT SELECT, INSERT, UPDATE ON prospective_items TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON review_items;
CREATE POLICY cortex_select ON review_items FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)));
DROP POLICY IF EXISTS cortex_insert ON review_items;
CREATE POLICY cortex_insert ON review_items FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id AND cortex_policy.memory_writable(m)) AND state = 'open' AND resolved_by IS NULL AND resolved_at IS NULL));
DROP POLICY IF EXISTS cortex_update ON review_items;
CREATE POLICY cortex_update ON review_items FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)));
GRANT SELECT, INSERT, UPDATE ON review_items TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON conflicts;
CREATE POLICY cortex_select ON conflicts FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_a_id) AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_b_id)));
DROP POLICY IF EXISTS cortex_insert ON conflicts;
CREATE POLICY cortex_insert ON conflicts FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND ((EXISTS (SELECT FROM public.memories m WHERE m.id = memory_a_id AND cortex_policy.memory_writable(m)) OR EXISTS (SELECT FROM public.memories m WHERE m.id = memory_b_id AND cortex_policy.memory_writable(m))) AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_a_id) AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_b_id) AND state = 'open' AND resolved_by IS NULL AND resolution IS NULL));
DROP POLICY IF EXISTS cortex_update ON conflicts;
CREATE POLICY cortex_update ON conflicts FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_a_id) AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_b_id)))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_a_id) AND EXISTS (SELECT FROM public.memories m WHERE m.id = memory_b_id)));
GRANT SELECT, INSERT, UPDATE ON conflicts TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON suppressions;
CREATE POLICY cortex_select ON suppressions FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_insert ON suppressions;
CREATE POLICY cortex_insert ON suppressions FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT, INSERT ON suppressions TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON suppression_shingles;
CREATE POLICY cortex_select ON suppression_shingles FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_insert ON suppression_shingles;
CREATE POLICY cortex_insert ON suppression_shingles FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT, INSERT ON suppression_shingles TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON deletion_ledger;
CREATE POLICY cortex_select ON deletion_ledger FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_insert ON deletion_ledger;
CREATE POLICY cortex_insert ON deletion_ledger FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT, INSERT (tenant_id,target_memory_id,content_hash,shingles,scope,reason,purged_at)
  ON deletion_ledger TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON jobs;
CREATE POLICY cortex_select ON jobs FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_insert ON jobs;
CREATE POLICY cortex_insert ON jobs FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_update ON jobs;
CREATE POLICY cortex_update ON jobs FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_delete ON jobs;
CREATE POLICY cortex_delete ON jobs FOR DELETE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT, INSERT, UPDATE, DELETE ON jobs TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON operations;
CREATE POLICY cortex_select ON operations FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_insert ON operations;
CREATE POLICY cortex_insert ON operations FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_update ON operations;
CREATE POLICY cortex_update ON operations FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT, INSERT, UPDATE ON operations TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON recall_log;
CREATE POLICY cortex_select ON recall_log FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (principal_id = cortex_policy.setting('principal_id') AND cortex_policy.member(workspace) AND workspace = cortex_policy.setting('workspace') AND project_id::text IS NOT DISTINCT FROM cortex_policy.setting('project_id') AND session_id::text IS NOT DISTINCT FROM cortex_policy.setting('session_id')));
DROP POLICY IF EXISTS cortex_insert ON recall_log;
CREATE POLICY cortex_insert ON recall_log FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (principal_id = cortex_policy.setting('principal_id') AND cortex_policy.member(workspace) AND workspace = cortex_policy.setting('workspace') AND project_id::text IS NOT DISTINCT FROM cortex_policy.setting('project_id') AND session_id::text IS NOT DISTINCT FROM cortex_policy.setting('session_id')));
GRANT SELECT, INSERT ON recall_log TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON vault_outbox;
CREATE POLICY cortex_select ON vault_outbox FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_insert ON vault_outbox;
CREATE POLICY cortex_insert ON vault_outbox FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_update ON vault_outbox;
CREATE POLICY cortex_update ON vault_outbox FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_delete ON vault_outbox;
CREATE POLICY cortex_delete ON vault_outbox FOR DELETE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT, INSERT, UPDATE, DELETE ON vault_outbox TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON training_telemetry;
CREATE POLICY cortex_select ON training_telemetry FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
DROP POLICY IF EXISTS cortex_insert ON training_telemetry;
CREATE POLICY cortex_insert ON training_telemetry FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin()));
GRANT SELECT, INSERT ON training_telemetry TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON learning_concepts;
CREATE POLICY cortex_select ON learning_concepts FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.project(workspace,project_id)));
DROP POLICY IF EXISTS cortex_insert ON learning_concepts;
CREATE POLICY cortex_insert ON learning_concepts FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.project(workspace,project_id)));
DROP POLICY IF EXISTS cortex_update ON learning_concepts;
CREATE POLICY cortex_update ON learning_concepts FOR UPDATE TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.project(workspace,project_id)))
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (cortex_policy.admin() AND cortex_policy.project(workspace,project_id)));
GRANT SELECT, INSERT, UPDATE ON learning_concepts TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON learning_attempts;
CREATE POLICY cortex_select ON learning_attempts FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id) AND EXISTS (SELECT FROM public.learning_concepts c WHERE c.id = concept_id)));
DROP POLICY IF EXISTS cortex_insert ON learning_attempts;
CREATE POLICY cortex_insert ON learning_attempts FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id AND cortex_policy.memory_writable(m)) AND EXISTS (SELECT FROM public.learning_concepts c WHERE c.id = concept_id)));
GRANT SELECT, INSERT ON learning_attempts TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON research_claims;
CREATE POLICY cortex_select ON research_claims FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id)));
DROP POLICY IF EXISTS cortex_insert ON research_claims;
CREATE POLICY cortex_insert ON research_claims FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id AND cortex_policy.memory_writable(m))));
GRANT SELECT, INSERT ON research_claims TO cortex_app;

DROP POLICY IF EXISTS cortex_select ON claim_evidence;
CREATE POLICY cortex_select ON claim_evidence FOR SELECT TO cortex_app
  USING (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id) AND EXISTS (SELECT FROM public.research_claims c WHERE c.id = claim_id)));
DROP POLICY IF EXISTS cortex_insert ON claim_evidence;
CREATE POLICY cortex_insert ON claim_evidence FOR INSERT TO cortex_app
  WITH CHECK (cortex_policy.tenant(tenant_id) AND (EXISTS (SELECT FROM public.memories m WHERE m.id = memory_id AND cortex_policy.memory_writable(m)) AND EXISTS (SELECT FROM public.research_claims c WHERE c.id = claim_id)));
GRANT SELECT, INSERT ON claim_evidence TO cortex_app;

REVOKE ALL ON SEQUENCE deletion_ledger_generation_seq FROM PUBLIC;
GRANT USAGE ON SEQUENCE deletion_ledger_generation_seq TO cortex_app;

-- Bootstrap an authenticated transaction by one complete bearer digest. The registry
-- remains unreadable before authentication and the digest never leaves this function.
CREATE OR REPLACE FUNCTION cortex_policy.authenticate_install(digest text)
RETURNS TABLE (id uuid, tenant_id uuid, agent_kind text, trust_level text, max_write_scope text, allowed_workspaces text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT i.id, i.tenant_id, i.agent_kind, i.trust_level, i.max_write_scope, i.allowed_workspaces
  FROM public.agent_installs i WHERE digest ~ '^[0-9a-f]{64}$' AND i.token_hash = digest
    AND i.revoked_at IS NULL AND i.quarantined_at IS NULL
$$;

-- An atomic claim can run inside a short worker transaction.
CREATE OR REPLACE FUNCTION cortex_policy.claim_job() RETURNS SETOF public.jobs
LANGUAGE sql VOLATILE AS $$
  UPDATE public.jobs j SET state = 'running', locked_at = clock_timestamp(), attempts = attempts + 1
  WHERE j.id = (SELECT q.id FROM public.jobs q WHERE q.state = 'queued' AND q.available_at <= now()
    ORDER BY q.available_at,q.id LIMIT 1 FOR UPDATE SKIP LOCKED)
  RETURNING j.*
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cortex_policy FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA cortex_policy TO cortex_app;
COMMIT;

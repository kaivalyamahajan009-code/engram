BEGIN;
SET LOCAL search_path = public, extensions;
INSERT INTO tenants (id, name) VALUES ('00000000-0000-4000-8000-000000000001', 'Development')
  ON CONFLICT (id) DO NOTHING;
INSERT INTO workspaces (tenant_id, slug, name) VALUES ('00000000-0000-4000-8000-000000000001','default','Default')
  ON CONFLICT (tenant_id, slug) DO NOTHING;
COMMIT;

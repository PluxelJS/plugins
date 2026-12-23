INSERT INTO "permission_roles" ("role_id", "name", "rank", "description")
SELECT "next_role_id", 'admin', 100, 'Default administrator role with all permissions'
FROM "policy_state"
WHERE "id" = 1
	AND NOT EXISTS (SELECT 1 FROM "permission_roles" WHERE lower("name") = 'admin');
--> statement-breakpoint
INSERT INTO "permission_grants" ("owner_kind", "owner_id", "definition_key", "pattern", "effect", "selector_json", "selector_hash", "primary_scope_key", "primary_scope_val", "expires_at")
SELECT 'role', CAST("next_role_id" AS TEXT), '*', '*', 'allow', '[]', '', NULL, NULL, NULL
FROM "policy_state"
WHERE "id" = 1
	AND EXISTS (SELECT 1 FROM "permission_roles" WHERE "role_id" = "policy_state"."next_role_id" AND "name" = 'admin');
--> statement-breakpoint
UPDATE "policy_state"
SET "next_role_id" = "next_role_id" + 1
WHERE "id" = 1
	AND EXISTS (SELECT 1 FROM "permission_roles" WHERE "role_id" = "policy_state"."next_role_id");

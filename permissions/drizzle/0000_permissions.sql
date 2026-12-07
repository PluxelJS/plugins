CREATE TABLE `permission_grants` (
	`grant_id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner_kind` text NOT NULL,
	`owner_id` text NOT NULL,
	`definition_key` text NOT NULL,
	`pattern` text NOT NULL,
	`effect` text NOT NULL,
	`selector_json` text NOT NULL,
	`selector_hash` text NOT NULL,
	`primary_scope_key` text,
	`primary_scope_val` text,
	`expires_at` integer,
	CONSTRAINT "permission_grant_id_valid" CHECK(typeof("permission_grants"."grant_id") = 'integer' and "permission_grants"."grant_id" between 1 and 9007199254740991),
	CONSTRAINT "permission_grant_owner_kind_valid" CHECK("permission_grants"."owner_kind" in ('subject', 'role')),
	CONSTRAINT "permission_grant_owner_id_valid" CHECK(typeof("permission_grants"."owner_id") = 'text' and "permission_grants"."owner_id" <> '' and instr("permission_grants"."owner_id", char(0)) = 0),
	CONSTRAINT "permission_grant_definition_valid" CHECK(typeof("permission_grants"."definition_key") = 'text' and "permission_grants"."definition_key" <> '' and instr("permission_grants"."definition_key", char(0)) = 0),
	CONSTRAINT "permission_grant_pattern_valid" CHECK(typeof("permission_grants"."pattern") = 'text' and "permission_grants"."pattern" <> '' and instr("permission_grants"."pattern", char(0)) = 0),
	CONSTRAINT "permission_grant_effect_valid" CHECK("permission_grants"."effect" in ('allow', 'deny')),
	CONSTRAINT "permission_grant_json_valid" CHECK(json_valid("permission_grants"."selector_json") and json_type("permission_grants"."selector_json") = 'array'),
	CONSTRAINT "permission_grant_hash_valid" CHECK(("permission_grants"."selector_json" = '[]' and "permission_grants"."selector_hash" = '') or
			("permission_grants"."selector_json" <> '[]' and length("permission_grants"."selector_hash") = 64 and "permission_grants"."selector_hash" not glob '*[^0-9a-f]*')),
	CONSTRAINT "permission_grant_scope_valid" CHECK(
			case when json_array_length("permission_grants"."selector_json") = 1 and json_array_length("permission_grants"."selector_json", '$[0].values') = 1
				then "permission_grants"."primary_scope_key" is not null and "permission_grants"."primary_scope_val" is not null
					and typeof("permission_grants"."primary_scope_key") = 'text' and "permission_grants"."primary_scope_key" <> '' and instr("permission_grants"."primary_scope_key", char(0)) = 0 and typeof("permission_grants"."primary_scope_val") = 'text' and "permission_grants"."primary_scope_val" <> '' and instr("permission_grants"."primary_scope_val", char(0)) = 0
					and "permission_grants"."primary_scope_key" = case
						when json_extract("permission_grants"."selector_json", '$[0].definition') is not null
						then json_extract("permission_grants"."selector_json", '$[0].definition') || '#' || json_extract("permission_grants"."selector_json", '$[0].key')
						else json_extract("permission_grants"."selector_json", '$[0].key')
					end
					and "permission_grants"."primary_scope_val" = json_extract("permission_grants"."selector_json", '$[0].values[0]')
				else "permission_grants"."primary_scope_key" is null and "permission_grants"."primary_scope_val" is null
			end
		),
	CONSTRAINT "permission_grant_expiry_valid" CHECK("permission_grants"."expires_at" is null or (typeof("permission_grants"."expires_at") = 'integer' and "permission_grants"."expires_at" between 0 and 9007199254740991))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_grants_logical` ON `permission_grants` (`owner_kind`,`owner_id`,`definition_key`,`pattern`,`selector_hash`);--> statement-breakpoint
CREATE INDEX `idx_grants_by_owner_scope` ON `permission_grants` (`owner_kind`,`owner_id`,`primary_scope_key`,`primary_scope_val`,`grant_id`);--> statement-breakpoint
CREATE INDEX `idx_grants_by_primary_scope` ON `permission_grants` (`primary_scope_key`,`primary_scope_val`,`grant_id`) WHERE "permission_grants"."primary_scope_key" is not null;--> statement-breakpoint
CREATE INDEX `idx_grants_by_expiry` ON `permission_grants` (`expires_at`) WHERE "permission_grants"."expires_at" is not null;--> statement-breakpoint
CREATE TABLE `permission_memberships` (
	`membership_id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_key` text NOT NULL,
	`role_id` integer NOT NULL,
	`selector_json` text NOT NULL,
	`selector_hash` text NOT NULL,
	`primary_scope_key` text,
	`primary_scope_val` text,
	`expires_at` integer,
	FOREIGN KEY (`role_id`) REFERENCES `permission_roles`(`role_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "permission_membership_id_valid" CHECK(typeof("permission_memberships"."membership_id") = 'integer' and "permission_memberships"."membership_id" between 1 and 9007199254740991),
	CONSTRAINT "permission_membership_subject_valid" CHECK(typeof("permission_memberships"."subject_key") = 'text' and "permission_memberships"."subject_key" <> '' and instr("permission_memberships"."subject_key", char(0)) = 0),
	CONSTRAINT "permission_membership_role_valid" CHECK("permission_memberships"."role_id" > 1 and typeof("permission_memberships"."role_id") = 'integer' and "permission_memberships"."role_id" between 2 and 9007199254740991),
	CONSTRAINT "permission_membership_json_valid" CHECK(json_valid("permission_memberships"."selector_json") and json_type("permission_memberships"."selector_json") = 'array'),
	CONSTRAINT "permission_membership_hash_valid" CHECK(("permission_memberships"."selector_json" = '[]' and "permission_memberships"."selector_hash" = '') or
			("permission_memberships"."selector_json" <> '[]' and length("permission_memberships"."selector_hash") = 64 and "permission_memberships"."selector_hash" not glob '*[^0-9a-f]*')),
	CONSTRAINT "permission_membership_scope_valid" CHECK(
			case when json_array_length("permission_memberships"."selector_json") = 1 and json_array_length("permission_memberships"."selector_json", '$[0].values') = 1
				then "permission_memberships"."primary_scope_key" is not null and "permission_memberships"."primary_scope_val" is not null
					and typeof("permission_memberships"."primary_scope_key") = 'text' and "permission_memberships"."primary_scope_key" <> '' and instr("permission_memberships"."primary_scope_key", char(0)) = 0 and typeof("permission_memberships"."primary_scope_val") = 'text' and "permission_memberships"."primary_scope_val" <> '' and instr("permission_memberships"."primary_scope_val", char(0)) = 0
					and "permission_memberships"."primary_scope_key" = case
						when json_extract("permission_memberships"."selector_json", '$[0].definition') is not null
						then json_extract("permission_memberships"."selector_json", '$[0].definition') || '#' || json_extract("permission_memberships"."selector_json", '$[0].key')
						else json_extract("permission_memberships"."selector_json", '$[0].key')
					end
					and "permission_memberships"."primary_scope_val" = json_extract("permission_memberships"."selector_json", '$[0].values[0]')
				else "permission_memberships"."primary_scope_key" is null and "permission_memberships"."primary_scope_val" is null
			end
		),
	CONSTRAINT "permission_membership_expiry_valid" CHECK("permission_memberships"."expires_at" is null or (typeof("permission_memberships"."expires_at") = 'integer' and "permission_memberships"."expires_at" between 0 and 9007199254740991))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_memberships_logical` ON `permission_memberships` (`subject_key`,`role_id`,`selector_hash`);--> statement-breakpoint
CREATE INDEX `idx_memberships_by_subject_scope` ON `permission_memberships` (`subject_key`,`primary_scope_key`,`primary_scope_val`,`membership_id`);--> statement-breakpoint
CREATE INDEX `idx_memberships_by_role` ON `permission_memberships` (`role_id`,`subject_key`,`membership_id`);--> statement-breakpoint
CREATE INDEX `idx_memberships_by_primary_scope` ON `permission_memberships` (`primary_scope_key`,`primary_scope_val`,`membership_id`) WHERE "permission_memberships"."primary_scope_key" is not null;--> statement-breakpoint
CREATE INDEX `idx_memberships_by_expiry` ON `permission_memberships` (`expires_at`) WHERE "permission_memberships"."expires_at" is not null;--> statement-breakpoint
CREATE TABLE `permission_role_parents` (
	`child_role_id` integer NOT NULL,
	`parent_role_id` integer NOT NULL,
	PRIMARY KEY(`child_role_id`, `parent_role_id`),
	FOREIGN KEY (`child_role_id`) REFERENCES `permission_roles`(`role_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_role_id`) REFERENCES `permission_roles`(`role_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "permission_role_parent_child_valid" CHECK("permission_role_parents"."child_role_id" > 1 and typeof("permission_role_parents"."child_role_id") = 'integer' and "permission_role_parents"."child_role_id" between 2 and 9007199254740991),
	CONSTRAINT "permission_role_parent_parent_valid" CHECK("permission_role_parents"."parent_role_id" > 1 and typeof("permission_role_parents"."parent_role_id") = 'integer' and "permission_role_parents"."parent_role_id" between 2 and 9007199254740991),
	CONSTRAINT "permission_role_parent_distinct" CHECK("permission_role_parents"."child_role_id" <> "permission_role_parents"."parent_role_id")
);
--> statement-breakpoint
CREATE INDEX `idx_role_parents_by_parent` ON `permission_role_parents` (`parent_role_id`,`child_role_id`);--> statement-breakpoint
CREATE TABLE `permission_roles` (
	`role_id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`rank` integer,
	`description` text,
	CONSTRAINT "permission_role_id_valid" CHECK(typeof("permission_roles"."role_id") = 'integer' and "permission_roles"."role_id" between 1 and 9007199254740991),
	CONSTRAINT "permission_role_name_valid" CHECK(typeof("permission_roles"."name") = 'text' and "permission_roles"."name" <> '' and instr("permission_roles"."name", char(0)) = 0),
	CONSTRAINT "permission_role_rank_valid" CHECK("permission_roles"."rank" is null or ("permission_roles"."role_id" > 1 and typeof("permission_roles"."rank") = 'integer' and "permission_roles"."rank" between 0 and 9007199254740991)),
	CONSTRAINT "permission_role_description_valid" CHECK("permission_roles"."description" is null or (typeof("permission_roles"."description") = 'text' and "permission_roles"."description" <> '' and instr("permission_roles"."description", char(0)) = 0))
);
--> statement-breakpoint
CREATE TABLE `policy_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`writer_epoch` integer NOT NULL,
	`next_role_id` integer NOT NULL,
	CONSTRAINT "policy_state_singleton" CHECK("policy_state"."id" = 1),
	CONSTRAINT "policy_revision_valid" CHECK(typeof("policy_state"."revision") = 'integer' and "policy_state"."revision" between 0 and 9007199254740991),
	CONSTRAINT "policy_writer_epoch_valid" CHECK(typeof("policy_state"."writer_epoch") = 'integer' and "policy_state"."writer_epoch" between 0 and 9007199254740991),
	CONSTRAINT "policy_next_role_id_valid" CHECK(typeof("policy_state"."next_role_id") = 'integer' and "policy_state"."next_role_id" between 2 and 9007199254740991)
);

--> statement-breakpoint
INSERT INTO "policy_state" ("id", "revision", "writer_epoch", "next_role_id") VALUES (1, 0, 0, 2);
--> statement-breakpoint
INSERT INTO "permission_roles" ("role_id", "name", "rank", "description") VALUES (1, '@everyone', NULL, NULL);
--> statement-breakpoint
CREATE TRIGGER "permission_base_role_delete" BEFORE DELETE ON "permission_roles"
WHEN OLD."role_id" = 1
BEGIN
	SELECT RAISE(ABORT, 'The base role cannot be deleted');
END;
--> statement-breakpoint
CREATE TRIGGER "permission_base_role_move" BEFORE UPDATE OF "role_id" ON "permission_roles"
WHEN OLD."role_id" = 1 AND NEW."role_id" <> 1
BEGIN
	SELECT RAISE(ABORT, 'The base role ID cannot be changed');
END;

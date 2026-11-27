CREATE TABLE `group_rules` (
	`group_id` integer NOT NULL,
	`definition_key` text NOT NULL,
	`scope_key` text NOT NULL,
	`pattern` text NOT NULL,
	`effect` text NOT NULL,
	PRIMARY KEY(`group_id`, `definition_key`, `scope_key`, `pattern`),
	FOREIGN KEY (`group_id`) REFERENCES `permission_groups`(`group_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "group_rule_scope_valid" CHECK(typeof("group_rules"."scope_key") = 'text' and instr("group_rules"."scope_key", char(0)) = 0),
	CONSTRAINT "group_rule_definition_valid" CHECK(typeof("group_rules"."definition_key") = 'text' and instr("group_rules"."definition_key", char(0)) = 0 and "group_rules"."definition_key" <> ''),
	CONSTRAINT "group_rule_pattern_valid" CHECK(typeof("group_rules"."pattern") = 'text' and instr("group_rules"."pattern", char(0)) = 0 and "group_rules"."pattern" <> ''),
	CONSTRAINT "group_rule_effect_valid" CHECK("group_rules"."effect" in ('allow','deny'))
);
--> statement-breakpoint
CREATE TABLE `permission_groups` (
	`group_id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`parent_group_id` integer,
	`rank` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`parent_group_id`) REFERENCES `permission_groups`(`group_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "permission_group_id_valid" CHECK("permission_groups"."group_id" between 1 and 9007199254740991),
	CONSTRAINT "permission_group_parent_not_self" CHECK("permission_groups"."parent_group_id" <> "permission_groups"."group_id"),
	CONSTRAINT "permission_group_name_valid" CHECK(typeof("permission_groups"."name") = 'text' and instr("permission_groups"."name", char(0)) = 0 and "permission_groups"."name" <> ''),
	CONSTRAINT "permission_group_rank_valid" CHECK(typeof("permission_groups"."rank") = 'integer' and "permission_groups"."rank" between -9007199254740991 and 9007199254740991)
);
--> statement-breakpoint
CREATE INDEX `permission_groups_by_parent` ON `permission_groups` (`parent_group_id`);--> statement-breakpoint
CREATE TABLE `permission_members` (
	`subject_key` text NOT NULL,
	`scope_key` text NOT NULL,
	`group_id` integer NOT NULL,
	PRIMARY KEY(`subject_key`, `scope_key`, `group_id`),
	FOREIGN KEY (`group_id`) REFERENCES `permission_groups`(`group_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "permission_member_subject_valid" CHECK(typeof("permission_members"."subject_key") = 'text' and instr("permission_members"."subject_key", char(0)) = 0 and "permission_members"."subject_key" <> ''),
	CONSTRAINT "permission_member_scope_valid" CHECK(typeof("permission_members"."scope_key") = 'text' and instr("permission_members"."scope_key", char(0)) = 0)
);
--> statement-breakpoint
CREATE INDEX `permission_members_by_group` ON `permission_members` (`group_id`,`subject_key`,`scope_key`);--> statement-breakpoint
CREATE TABLE `policy_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`writer_epoch` integer NOT NULL,
	CONSTRAINT "policy_state_singleton" CHECK("policy_state"."id" = 1),
	CONSTRAINT "policy_revision_valid" CHECK(typeof("policy_state"."revision") = 'integer' and "policy_state"."revision" between 0 and 9007199254740991),
	CONSTRAINT "policy_writer_epoch_valid" CHECK(typeof("policy_state"."writer_epoch") = 'integer' and "policy_state"."writer_epoch" between 0 and 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE `subject_rules` (
	`subject_key` text NOT NULL,
	`definition_key` text NOT NULL,
	`scope_key` text NOT NULL,
	`pattern` text NOT NULL,
	`effect` text NOT NULL,
	PRIMARY KEY(`subject_key`, `definition_key`, `scope_key`, `pattern`),
	CONSTRAINT "subject_rule_subject_valid" CHECK(typeof("subject_rules"."subject_key") = 'text' and instr("subject_rules"."subject_key", char(0)) = 0 and "subject_rules"."subject_key" <> ''),
	CONSTRAINT "subject_rule_scope_valid" CHECK(typeof("subject_rules"."scope_key") = 'text' and instr("subject_rules"."scope_key", char(0)) = 0),
	CONSTRAINT "subject_rule_definition_valid" CHECK(typeof("subject_rules"."definition_key") = 'text' and instr("subject_rules"."definition_key", char(0)) = 0 and "subject_rules"."definition_key" <> ''),
	CONSTRAINT "subject_rule_pattern_valid" CHECK(typeof("subject_rules"."pattern") = 'text' and instr("subject_rules"."pattern", char(0)) = 0 and "subject_rules"."pattern" <> ''),
	CONSTRAINT "subject_rule_effect_valid" CHECK("subject_rules"."effect" in ('allow','deny'))
);
--> statement-breakpoint
INSERT INTO "policy_state" ("id", "revision", "writer_epoch") VALUES (1, 0, 0);
--> statement-breakpoint
INSERT INTO "permission_groups" ("group_id", "name", "parent_group_id", "rank") VALUES (1, '默认组', NULL, 0);

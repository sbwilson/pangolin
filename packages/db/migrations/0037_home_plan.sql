CREATE TABLE `home_plan` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`created_by` text NOT NULL,
	`inputs_json` text NOT NULL,
	`scenarios_json` text NOT NULL,
	`headline_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`created_by`) REFERENCES `person`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "home_plan_inputs_json" CHECK(json_valid("home_plan"."inputs_json")),
	CONSTRAINT "home_plan_scenarios_json" CHECK(json_valid("home_plan"."scenarios_json")),
	CONSTRAINT "home_plan_headline_json" CHECK(json_valid("home_plan"."headline_json"))
) STRICT;

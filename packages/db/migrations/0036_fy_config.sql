CREATE TABLE `fy_config` (
	`fy` integer NOT NULL,
	`key` text NOT NULL,
	`value_json` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`fy`, `key`),
	CONSTRAINT "fy_config_fy" CHECK("fy_config"."fy" > 0),
	CONSTRAINT "fy_config_key" CHECK(length("fy_config"."key") > 0)
) STRICT;

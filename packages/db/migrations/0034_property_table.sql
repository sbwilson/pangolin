CREATE TABLE `property` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`place` text,
	`kind` text NOT NULL,
	`value_account_id` text NOT NULL,
	`loan_account_id` text,
	`weekly_rent_cents` integer,
	`purchase_price_cents` integer,
	`purchased_on` text,
	`cost_base_adjustments_cents` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`value_account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`loan_account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "property_kind" CHECK("property"."kind" IN ('investment', 'home'))
) STRICT;
--> statement-breakpoint
CREATE TABLE `__new_split` (
	`id` text PRIMARY KEY NOT NULL,
	`transaction_id` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`category_id` text,
	`activity_id` text,
	`beneficiary` text NOT NULL,
	`property_id` text,
	`tax_category_id` text,
	`deductible_bp` integer,
	`memo` text,
	`category_source` text,
	`activity_source` text,
	`tax_category_source` text,
	`beneficiary_source` text,
	`deductible_bp_source` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`transaction_id`) REFERENCES `transaction`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `category`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`activity_id`) REFERENCES `activity`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`property_id`) REFERENCES `property`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`tax_category_id`) REFERENCES `tax_category`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "split_deductible_bp" CHECK("deductible_bp" IS NULL OR "deductible_bp" BETWEEN 0 AND 10000),
	CONSTRAINT "split_category_source" CHECK("category_source" IS NULL OR "category_source" IN ('user', 'rule', 'payee', 'activity', 'llm')),
	CONSTRAINT "split_activity_source" CHECK("activity_source" IS NULL OR "activity_source" IN ('user', 'rule', 'payee', 'activity', 'llm')),
	CONSTRAINT "split_tax_category_source" CHECK("tax_category_source" IS NULL OR "tax_category_source" IN ('user', 'rule', 'payee', 'activity', 'llm')),
	CONSTRAINT "split_beneficiary_source" CHECK("beneficiary_source" IS NULL OR "beneficiary_source" IN ('user', 'rule', 'payee', 'activity', 'llm')),
	CONSTRAINT "split_deductible_bp_source" CHECK("deductible_bp_source" IS NULL OR "deductible_bp_source" IN ('user', 'rule', 'payee', 'activity', 'llm')),
	CONSTRAINT "split_beneficiary" CHECK(length("beneficiary") > 0)
) STRICT;
--> statement-breakpoint
INSERT INTO `__new_split`("id", "transaction_id", "amount_cents", "category_id", "activity_id", "beneficiary", "property_id", "tax_category_id", "deductible_bp", "memo", "category_source", "activity_source", "tax_category_source", "beneficiary_source", "deductible_bp_source", "created_at", "updated_at") SELECT "id", "transaction_id", "amount_cents", "category_id", "activity_id", "beneficiary", "property_id", "tax_category_id", "deductible_bp", "memo", "category_source", "activity_source", "tax_category_source", "beneficiary_source", "deductible_bp_source", "created_at", "updated_at" FROM `split`;--> statement-breakpoint
DROP TABLE `split`;--> statement-breakpoint
-- The 0012 FTS triggers query `split`. Without legacy mode the rename re-parses the schema
-- while the old table is already dropped ("no such table: main.split"); legacy mode defers
-- that, and the unqualified CHECK columns bind by name after the rename.
PRAGMA legacy_alter_table=ON;--> statement-breakpoint
ALTER TABLE `__new_split` RENAME TO `split`;--> statement-breakpoint
PRAGMA legacy_alter_table=OFF;--> statement-breakpoint
CREATE INDEX `split_transaction_idx` ON `split` (`transaction_id`,`category_id`);--> statement-breakpoint
CREATE INDEX `split_category_idx` ON `split` (`category_id`);--> statement-breakpoint
CREATE INDEX `split_activity_idx` ON `split` (`activity_id`);--> statement-breakpoint
-- The three 0012 search triggers were defined ON split: DROP TABLE removed them with
-- the old table, so they are recreated verbatim for the rebuilt one.
CREATE TRIGGER txn_fts_split_insert AFTER INSERT ON split
BEGIN
  DELETE FROM txn_fts WHERE rowid IN (SELECT t.search_id FROM "transaction" AS t WHERE t.id = NEW.transaction_id);
  INSERT INTO txn_fts (rowid, description, notes, memo, payee, payee_scoped, tags, tags_scoped)
  SELECT t.search_id, t.description_raw, coalesce(t.notes, ''),
    coalesce((SELECT group_concat(s.memo, ' ') FROM split AS s WHERE s.transaction_id = t.id AND s.memo IS NOT NULL), ''),
    coalesce((SELECT p.name FROM payee AS p WHERE p.id = t.payee_id AND p.scope_person_id IS NULL), ''),
    coalesce((SELECT p.name FROM payee AS p WHERE p.id = t.payee_id AND p.scope_person_id IS NOT NULL), ''),
    coalesce((SELECT group_concat(g.name, ' ') FROM split AS s JOIN split_tag AS st ON st.split_id = s.id JOIN tag AS g ON g.id = st.tag_id WHERE s.transaction_id = t.id AND g.deleted_at IS NULL AND g.scope_person_id IS NULL), ''),
    coalesce((SELECT group_concat(g.name, ' ') FROM split AS s JOIN split_tag AS st ON st.split_id = s.id JOIN tag AS g ON g.id = st.tag_id WHERE s.transaction_id = t.id AND g.deleted_at IS NULL AND g.scope_person_id IS NOT NULL), '')
  FROM "transaction" AS t WHERE t.id = NEW.transaction_id AND t.search_id IS NOT NULL;
END;--> statement-breakpoint
CREATE TRIGGER txn_fts_split_update AFTER UPDATE OF memo, transaction_id ON split
BEGIN
  DELETE FROM txn_fts WHERE rowid IN (SELECT t.search_id FROM "transaction" AS t WHERE t.id = OLD.transaction_id);
  INSERT INTO txn_fts (rowid, description, notes, memo, payee, payee_scoped, tags, tags_scoped)
  SELECT t.search_id, t.description_raw, coalesce(t.notes, ''),
    coalesce((SELECT group_concat(s.memo, ' ') FROM split AS s WHERE s.transaction_id = t.id AND s.memo IS NOT NULL), ''),
    coalesce((SELECT p.name FROM payee AS p WHERE p.id = t.payee_id AND p.scope_person_id IS NULL), ''),
    coalesce((SELECT p.name FROM payee AS p WHERE p.id = t.payee_id AND p.scope_person_id IS NOT NULL), ''),
    coalesce((SELECT group_concat(g.name, ' ') FROM split AS s JOIN split_tag AS st ON st.split_id = s.id JOIN tag AS g ON g.id = st.tag_id WHERE s.transaction_id = t.id AND g.deleted_at IS NULL AND g.scope_person_id IS NULL), ''),
    coalesce((SELECT group_concat(g.name, ' ') FROM split AS s JOIN split_tag AS st ON st.split_id = s.id JOIN tag AS g ON g.id = st.tag_id WHERE s.transaction_id = t.id AND g.deleted_at IS NULL AND g.scope_person_id IS NOT NULL), '')
  FROM "transaction" AS t WHERE t.id = OLD.transaction_id AND t.search_id IS NOT NULL;
  DELETE FROM txn_fts WHERE rowid IN (SELECT t.search_id FROM "transaction" AS t WHERE t.id = NEW.transaction_id);
  INSERT INTO txn_fts (rowid, description, notes, memo, payee, payee_scoped, tags, tags_scoped)
  SELECT t.search_id, t.description_raw, coalesce(t.notes, ''),
    coalesce((SELECT group_concat(s.memo, ' ') FROM split AS s WHERE s.transaction_id = t.id AND s.memo IS NOT NULL), ''),
    coalesce((SELECT p.name FROM payee AS p WHERE p.id = t.payee_id AND p.scope_person_id IS NULL), ''),
    coalesce((SELECT p.name FROM payee AS p WHERE p.id = t.payee_id AND p.scope_person_id IS NOT NULL), ''),
    coalesce((SELECT group_concat(g.name, ' ') FROM split AS s JOIN split_tag AS st ON st.split_id = s.id JOIN tag AS g ON g.id = st.tag_id WHERE s.transaction_id = t.id AND g.deleted_at IS NULL AND g.scope_person_id IS NULL), ''),
    coalesce((SELECT group_concat(g.name, ' ') FROM split AS s JOIN split_tag AS st ON st.split_id = s.id JOIN tag AS g ON g.id = st.tag_id WHERE s.transaction_id = t.id AND g.deleted_at IS NULL AND g.scope_person_id IS NOT NULL), '')
  FROM "transaction" AS t WHERE t.id = NEW.transaction_id AND t.search_id IS NOT NULL;
END;--> statement-breakpoint
CREATE TRIGGER txn_fts_split_delete AFTER DELETE ON split
BEGIN
  DELETE FROM txn_fts WHERE rowid IN (SELECT t.search_id FROM "transaction" AS t WHERE t.id = OLD.transaction_id);
  INSERT INTO txn_fts (rowid, description, notes, memo, payee, payee_scoped, tags, tags_scoped)
  SELECT t.search_id, t.description_raw, coalesce(t.notes, ''),
    coalesce((SELECT group_concat(s.memo, ' ') FROM split AS s WHERE s.transaction_id = t.id AND s.memo IS NOT NULL), ''),
    coalesce((SELECT p.name FROM payee AS p WHERE p.id = t.payee_id AND p.scope_person_id IS NULL), ''),
    coalesce((SELECT p.name FROM payee AS p WHERE p.id = t.payee_id AND p.scope_person_id IS NOT NULL), ''),
    coalesce((SELECT group_concat(g.name, ' ') FROM split AS s JOIN split_tag AS st ON st.split_id = s.id JOIN tag AS g ON g.id = st.tag_id WHERE s.transaction_id = t.id AND g.deleted_at IS NULL AND g.scope_person_id IS NULL), ''),
    coalesce((SELECT group_concat(g.name, ' ') FROM split AS s JOIN split_tag AS st ON st.split_id = s.id JOIN tag AS g ON g.id = st.tag_id WHERE s.transaction_id = t.id AND g.deleted_at IS NULL AND g.scope_person_id IS NOT NULL), '')
  FROM "transaction" AS t WHERE t.id = OLD.transaction_id AND t.search_id IS NOT NULL;
END;
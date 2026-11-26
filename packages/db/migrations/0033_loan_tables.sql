CREATE TABLE `loan_interest_entry` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`interest_cents` integer NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "loan_interest_entry_source" CHECK("loan_interest_entry"."source" IN ('user', 'statement')),
	CONSTRAINT "loan_interest_entry_interest" CHECK("loan_interest_entry"."interest_cents" >= 0)
) STRICT;
--> statement-breakpoint
CREATE TABLE `loan_rate_change` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`effective_from` text NOT NULL,
	`rate` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX `loan_rate_change_account_effective` ON `loan_rate_change` (`account_id`,`effective_from`);--> statement-breakpoint
CREATE TABLE `loan_terms` (
	`account_id` text PRIMARY KEY NOT NULL,
	`lender` text NOT NULL,
	`loan_type` text NOT NULL,
	`borrowed_cents` integer NOT NULL,
	`start_on` text NOT NULL,
	`term_months` integer NOT NULL,
	`repayment_cents` integer NOT NULL,
	`repayment_cadence` text NOT NULL,
	`comparison_rate` text,
	`yearly_extra_cap_cents` integer,
	`offset_account_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`offset_account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "loan_terms_repayment_cadence" CHECK("loan_terms"."repayment_cadence" IN ('weekly', 'fortnightly', 'monthly')),
	CONSTRAINT "loan_terms_loan_type" CHECK("loan_terms"."loan_type" IN ('principal_and_interest', 'interest_only', 'line_of_credit', 'other')),
	CONSTRAINT "loan_terms_borrowed" CHECK("loan_terms"."borrowed_cents" > 0),
	CONSTRAINT "loan_terms_term" CHECK("loan_terms"."term_months" BETWEEN 1 AND 1200),
	CONSTRAINT "loan_terms_repayment" CHECK("loan_terms"."repayment_cents" > 0),
	CONSTRAINT "loan_terms_yearly_extra_cap" CHECK("loan_terms"."yearly_extra_cap_cents" >= 0)
) STRICT;

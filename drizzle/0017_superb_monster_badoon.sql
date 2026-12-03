ALTER TABLE `bank_captures` ADD `similar_transaction_id` text REFERENCES transactions(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `bank_captures` ADD `similar_count` integer;
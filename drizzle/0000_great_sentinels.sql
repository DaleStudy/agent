CREATE TABLE `jobs` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session` text NOT NULL,
	`id` text NOT NULL,
	`question` text NOT NULL,
	`answer` text,
	`sources` text,
	`status` text NOT NULL,
	`started` integer NOT NULL,
	`updated` integer NOT NULL,
	`neurons` integer NOT NULL,
	FOREIGN KEY (`session`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_request` ON `jobs` (`session`,`id`);--> statement-breakpoint
CREATE INDEX `history` ON `jobs` (`session`,`seq`);--> statement-breakpoint
CREATE INDEX `daily` ON `jobs` (`started`);--> statement-breakpoint
CREATE INDEX `active` ON `jobs` (`status`,`started`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`created` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sessions_owner` ON `sessions` (`owner`);
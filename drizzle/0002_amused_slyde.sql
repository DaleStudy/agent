CREATE TABLE `audit` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`actor` text NOT NULL,
	`target` text NOT NULL,
	`at` integer NOT NULL,
	`reason` text NOT NULL,
	`action` text NOT NULL,
	FOREIGN KEY (`target`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `totals` (
	`month` text NOT NULL,
	`kind` text NOT NULL,
	`repo` text NOT NULL,
	`status` text NOT NULL,
	`count` integer NOT NULL,
	`neurons` integer NOT NULL,
	`elapsed` integer NOT NULL,
	`sandbox` integer NOT NULL,
	`ai` integer NOT NULL,
	`aiErrors` integer NOT NULL,
	`github` integer NOT NULL,
	`githubErrors` integer NOT NULL,
	`commands` integer NOT NULL,
	`commandErrors` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `monthly` ON `totals` (`month`,`kind`,`repo`,`status`);--> statement-breakpoint
ALTER TABLE `jobs` ADD `files` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `metrics` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `title` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `login` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `archived` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `sessions` ADD `deleted` integer;
CREATE TABLE `discord_events` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner` text NOT NULL,
	`member` text NOT NULL,
	`action` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `discord_links` (
	`owner` text PRIMARY KEY NOT NULL,
	`member` text NOT NULL,
	`version` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `discord_links_member_unique` ON `discord_links` (`member`);--> statement-breakpoint
CREATE TABLE `discord_sources` (
	`session` text NOT NULL,
	`channel` text NOT NULL,
	FOREIGN KEY (`session`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `discord_source` ON `discord_sources` (`session`,`channel`);--> statement-breakpoint
CREATE TABLE `discord_states` (
	`owner` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`binding` text NOT NULL,
	`verifier` text NOT NULL,
	`expires` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `sessions` ADD `discordScope` text;
--> statement-breakpoint
CREATE TRIGGER discord_linked AFTER INSERT ON discord_links BEGIN
 INSERT INTO discord_events(owner,member,action,at) VALUES(new.owner,new.member,'link',unixepoch()*1000);
END;
--> statement-breakpoint
CREATE TRIGGER discord_unlinked AFTER DELETE ON discord_links BEGIN
 INSERT INTO discord_events(owner,member,action,at) VALUES(old.owner,old.member,'unlink',unixepoch()*1000);
END;

CREATE TABLE `team_memberships` (
	`team_id` text NOT NULL,
	`account_id` text NOT NULL,
	`invitation_id` text NOT NULL UNIQUE,
	`accepted_at` integer,
	CONSTRAINT `team_memberships_pk` PRIMARY KEY(`team_id`, `account_id`),
	CONSTRAINT `fk_team_memberships_team_id_teams_id_fk` FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_team_memberships_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`)
);
--> statement-breakpoint
CREATE TABLE `teams` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`owner_id` text NOT NULL,
	CONSTRAINT `fk_teams_owner_id_accounts_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `accounts`(`id`)
);
--> statement-breakpoint
CREATE INDEX `team_memberships_account_id` ON `team_memberships` (`account_id`);--> statement-breakpoint
CREATE INDEX `teams_owner_id` ON `teams` (`owner_id`);
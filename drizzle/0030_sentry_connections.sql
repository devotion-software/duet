CREATE TABLE `sentry_connections` (
	`id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	`org_slug` varchar(100) NOT NULL,
	`kind` enum('integration','personal') NOT NULL,
	`token` text NOT NULL,
	`installation_id` varchar(64),
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `sentry_connections_id` PRIMARY KEY(`id`),
	CONSTRAINT `sentry_connections_unique` UNIQUE(`user_id`,`org_slug`)
);
--> statement-breakpoint
CREATE TABLE `sentry_issue_tasks` (
	`sentry_issue_id` varchar(32) NOT NULL,
	`todo_id` varchar(36) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `sentry_issue_tasks_sentry_issue_id` PRIMARY KEY(`sentry_issue_id`)
);
--> statement-breakpoint
CREATE TABLE `sentry_project_links` (
	`id` varchar(36) NOT NULL,
	`project_id` varchar(36) NOT NULL,
	`connection_id` varchar(36),
	`org_slug` varchar(100) NOT NULL,
	`sentry_project_id` varchar(32) NOT NULL,
	`sentry_project_slug` varchar(100) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `sentry_project_links_id` PRIMARY KEY(`id`),
	CONSTRAINT `sentry_project_links_unique` UNIQUE(`sentry_project_id`)
);
--> statement-breakpoint
ALTER TABLE `sentry_connections` ADD CONSTRAINT `sentry_connections_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sentry_issue_tasks` ADD CONSTRAINT `sentry_issue_tasks_todo_id_todos_id_fk` FOREIGN KEY (`todo_id`) REFERENCES `todos`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sentry_project_links` ADD CONSTRAINT `sentry_project_links_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `sentry_project_links` ADD CONSTRAINT `sentry_project_links_connection_id_sentry_connections_id_fk` FOREIGN KEY (`connection_id`) REFERENCES `sentry_connections`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `sentry_issue_tasks_todo_idx` ON `sentry_issue_tasks` (`todo_id`);--> statement-breakpoint
CREATE INDEX `sentry_project_links_project_idx` ON `sentry_project_links` (`project_id`);
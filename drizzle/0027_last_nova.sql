CREATE TABLE `todo_updates` (
	`id` varchar(36) NOT NULL,
	`todo_id` varchar(36) NOT NULL,
	`author_id` varchar(36),
	`body` text,
	`source` enum('user','ai') NOT NULL DEFAULT 'user',
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `todo_updates_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `attachments` ADD `update_id` varchar(36);--> statement-breakpoint
ALTER TABLE `todo_updates` ADD CONSTRAINT `todo_updates_todo_id_todos_id_fk` FOREIGN KEY (`todo_id`) REFERENCES `todos`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `todo_updates` ADD CONSTRAINT `todo_updates_author_id_user_id_fk` FOREIGN KEY (`author_id`) REFERENCES `user`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `todo_updates_todo_idx` ON `todo_updates` (`todo_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `attachments` ADD CONSTRAINT `attachments_update_id_todo_updates_id_fk` FOREIGN KEY (`update_id`) REFERENCES `todo_updates`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `attachments_update_idx` ON `attachments` (`update_id`);
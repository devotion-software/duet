CREATE TABLE `todo_assignees` (
	`todo_id` varchar(36) NOT NULL,
	`user_id` varchar(36) NOT NULL,
	CONSTRAINT `todo_assignees_todo_id_user_id_pk` PRIMARY KEY(`todo_id`,`user_id`)
);
--> statement-breakpoint
ALTER TABLE `todos` DROP FOREIGN KEY `todos_assignee_id_user_id_fk`;
--> statement-breakpoint
DROP INDEX `todos_assignee_idx` ON `todos`;--> statement-breakpoint
ALTER TABLE `todo_assignees` ADD CONSTRAINT `todo_assignees_todo_id_todos_id_fk` FOREIGN KEY (`todo_id`) REFERENCES `todos`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `todo_assignees` ADD CONSTRAINT `todo_assignees_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `todo_assignees_user_idx` ON `todo_assignees` (`user_id`);--> statement-breakpoint
-- Carry each task's single assignee over before the column goes.
INSERT INTO `todo_assignees` (`todo_id`, `user_id`) SELECT `id`, `assignee_id` FROM `todos` WHERE `assignee_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `todos` DROP COLUMN `assignee_id`;
CREATE TABLE `todo_dependencies` (
	`todo_id` varchar(36) NOT NULL,
	`depends_on_id` varchar(36) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `todo_dependencies_todo_id_depends_on_id_pk` PRIMARY KEY(`todo_id`,`depends_on_id`)
);
--> statement-breakpoint
ALTER TABLE `todos` ADD `on_hold_at` timestamp(3);--> statement-breakpoint
ALTER TABLE `todo_dependencies` ADD CONSTRAINT `todo_dependencies_todo_id_todos_id_fk` FOREIGN KEY (`todo_id`) REFERENCES `todos`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `todo_dependencies` ADD CONSTRAINT `todo_dependencies_depends_on_id_todos_id_fk` FOREIGN KEY (`depends_on_id`) REFERENCES `todos`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `todo_dependencies_depends_on_idx` ON `todo_dependencies` (`depends_on_id`);
CREATE TABLE `workspace_saved_views` (
	`workspace_id` text NOT NULL,
	`item_id` text NOT NULL,
	`definition` text NOT NULL,
	CONSTRAINT `workspace_saved_views_pk` PRIMARY KEY(`workspace_id`, `item_id`),
	CONSTRAINT `fk_workspace_saved_views_workspace_id_item_id_workspace_items_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`item_id`) REFERENCES `workspace_items`(`workspace_id`,`id`) ON DELETE CASCADE
);

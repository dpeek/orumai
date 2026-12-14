CREATE TABLE `item_relations` (
	`account_id` text NOT NULL,
	`first_id` text NOT NULL,
	`second_id` text NOT NULL,
	CONSTRAINT `item_relations_pk` PRIMARY KEY(`account_id`, `first_id`, `second_id`),
	CONSTRAINT `fk_item_relations_account_id_first_id_items_account_id_id_fk` FOREIGN KEY (`account_id`,`first_id`) REFERENCES `items`(`account_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_item_relations_account_id_second_id_items_account_id_id_fk` FOREIGN KEY (`account_id`,`second_id`) REFERENCES `items`(`account_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT "item_relations_order" CHECK("first_id" < "second_id")
);
--> statement-breakpoint
CREATE INDEX `item_relations_by_second` ON `item_relations` (`account_id`,`second_id`,`first_id`);
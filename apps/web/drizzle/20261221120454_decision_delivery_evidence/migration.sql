CREATE TABLE `decision_delivery_attempts` (
	`decision_id` text NOT NULL,
	`run_id` text NOT NULL,
	`attempt` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`outcome` text,
	`evidence` text NOT NULL,
	CONSTRAINT `decision_delivery_attempts_pk` PRIMARY KEY(`decision_id`, `run_id`, `attempt`),
	CONSTRAINT `fk_decision_delivery_attempts_decision_id_decisions_id_fk` FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON DELETE CASCADE
);

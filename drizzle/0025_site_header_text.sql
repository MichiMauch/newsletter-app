-- Persönlicher Kopf: eine Absenderzeile auf Weiss statt Farbbalken.
ALTER TABLE `sites` ADD `header_text` text;--> statement-breakpoint
UPDATE `sites` SET `header_text` = 'Sibylle und Michi aus dem Tiny House KOKOMO' WHERE `id` = 'kokomo';

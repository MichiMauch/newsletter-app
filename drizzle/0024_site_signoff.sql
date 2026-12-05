-- Gruss am Ende jeder Ausgabe: Text, rundes Foto, Namen. Ohne Namen kein Gruss.
ALTER TABLE `sites` ADD `signoff_greeting` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `signoff_names` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `signoff_image_url` text;--> statement-breakpoint
UPDATE `sites` SET
  `signoff_greeting` = 'Herzliche Grüsse',
  `signoff_names` = 'Sibylle & Michi',
  `signoff_image_url` = 'https://newsletter.kokomo.house/signoff/kokomo.jpg'
WHERE `id` = 'kokomo';

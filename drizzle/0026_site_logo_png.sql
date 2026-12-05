-- Bildmarke als PNG: Gmail und Outlook zeigen SVG in Mails nicht an.
UPDATE `sites` SET `logo_url` = 'https://newsletter.kokomo.house/brand/kokomo-bildmarke.png'
WHERE `id` = 'kokomo' AND `logo_url` = 'https://www.kokomo.house/static/images/kokomo-bildmarke.svg';

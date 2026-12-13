-- Threads without a subject keep an empty title; the app shows "(no subject)" in its language.
UPDATE blocks SET title = '', search_title = ''
WHERE kind = 'mail_thread' AND title = '(sans objet)';

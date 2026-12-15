-- Down to which UID the folder is stored without a hole. NULL: down to the oldest stored UID.
-- Set before a search brings in older mail from further down, so that paging and reconciling
-- still go from here and not from that lone message.
ALTER TABLE mail_folders ADD COLUMN paged_to INTEGER;

-- How an audited change was made, when the actor alone does not say it: a CLI run on the host records its
-- script, the release that ran it, the account on the host and the address the SSH session came from.
-- Free-form on purpose; null for a change made in the console, whose session already identifies it.
ALTER TABLE audit_record ADD COLUMN context jsonb;

-- An alert whose condition never reports itself gone (a refused origin, for one) stays open until someone closes it by
-- hand. The alert keeps who closed it and why; a clearance by the condition itself leaves both empty.
ALTER TABLE alert ADD COLUMN cleared_by uuid REFERENCES administrator(id);
ALTER TABLE alert ADD COLUMN clearance_note text CHECK (clearance_note IS NULL OR length(clearance_note) BETWEEN 1 AND 512);

-- Production never re-runs the seed, so the Owner gets the new permission here. Idempotent.
INSERT INTO role_permission (role_id, permission_key)
SELECT id, 'oversight.alerts.close' FROM role WHERE name = 'Owner'
ON CONFLICT DO NOTHING;

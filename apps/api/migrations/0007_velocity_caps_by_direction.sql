-- Velocity caps by direction: a cap left empty is open. Disbursement routes still require all four,
-- which the grant enforces since only it knows the route's direction; a cap that is set is at least one.
ALTER TABLE entitlement_version
  ALTER COLUMN count_24h DROP NOT NULL,
  ALTER COLUMN value_24h DROP NOT NULL,
  ALTER COLUMN count_30d DROP NOT NULL,
  ALTER COLUMN value_30d DROP NOT NULL,
  DROP CONSTRAINT entitlement_version_count_24h_check,
  DROP CONSTRAINT entitlement_version_value_24h_check,
  DROP CONSTRAINT entitlement_version_count_30d_check,
  DROP CONSTRAINT entitlement_version_value_30d_check,
  ADD CONSTRAINT entitlement_version_count_24h_check CHECK (count_24h IS NULL OR count_24h >= 1),
  ADD CONSTRAINT entitlement_version_value_24h_check CHECK (value_24h IS NULL OR value_24h >= 1),
  ADD CONSTRAINT entitlement_version_count_30d_check CHECK (count_30d IS NULL OR count_30d >= 1),
  ADD CONSTRAINT entitlement_version_value_30d_check CHECK (value_30d IS NULL OR value_30d >= 1);

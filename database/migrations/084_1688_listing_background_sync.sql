BEGIN;

CREATE TABLE integration_1688_listing_sync_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  run_at time without time zone NOT NULL DEFAULT '03:00',
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Latest run and durable checkpoint for each shop. The schedule date survives manual runs.
CREATE TABLE integration_1688_listing_sync_jobs (
  connection_id uuid PRIMARY KEY REFERENCES integration_1688_connections(id) ON DELETE CASCADE,
  run_id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  trigger text NOT NULL CHECK (trigger IN ('manual', 'scheduled')),
  mode text NOT NULL CHECK (mode IN ('full', 'incremental')),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','incomplete','failed','cancelled')),
  scheduled_for date,
  window_from timestamptz,
  window_to timestamptz,
  next_page integer NOT NULL DEFAULT 1 CHECK (next_page > 0),
  read_count integer NOT NULL DEFAULT 0 CHECK (read_count >= 0),
  total integer CHECK (total >= 0),
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  message text,
  available_at timestamptz NOT NULL DEFAULT now(),
  queued_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX idx_1688_listing_sync_ready ON integration_1688_listing_sync_jobs(available_at, connection_id)
  WHERE status IN ('queued','running');

COMMIT;

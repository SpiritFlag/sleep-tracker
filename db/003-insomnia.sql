DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'sleep_sessions'::regclass
      AND conname = 'sleep_sessions_type_and_end_check'
  ) THEN
    ALTER TABLE sleep_sessions
      DROP CONSTRAINT sleep_sessions_sleep_type_check,
      ADD CONSTRAINT sleep_sessions_type_and_end_check CHECK (
        sleep_type IN ('unspecified', 'night', 'nap')
        OR (sleep_type = 'insomnia' AND ended_at IS NOT NULL)
      );
  END IF;
END $$;

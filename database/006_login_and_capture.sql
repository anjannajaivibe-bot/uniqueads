-- Fresh-install parity with the existing password login and field capture schema.
ALTER TABLE public.app_users
  ALTER COLUMN email DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS username text,
  ADD COLUMN IF NOT EXISTS password_hash text,
  ADD COLUMN IF NOT EXISTS team_name text,
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS password_changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS failed_login_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz,
  ADD COLUMN IF NOT EXISTS worker_id uuid REFERENCES public.workers(id);
CREATE UNIQUE INDEX IF NOT EXISTS app_users_username_lower_uidx
  ON public.app_users(lower(username));
CREATE TABLE IF NOT EXISTS public.app_login_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_user_id uuid REFERENCES public.app_users(id),
  username text NOT NULL,
  success boolean NOT NULL,
  ip_address text,
  user_agent text,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.work_photos
  ADD COLUMN IF NOT EXISTS gps_accuracy_m numeric,
  ADD COLUMN IF NOT EXISTS device_captured_at timestamptz,
  ADD COLUMN IF NOT EXISTS server_received_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS captured_by_username text,
  ADD COLUMN IF NOT EXISTS capture_source text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS is_live_capture boolean NOT NULL DEFAULT false;

-- Install the existing production proof guard on new databases only.
DO $install$
BEGIN
  IF to_regprocedure('public.enforce_live_completion_photo()') IS NULL THEN
    CREATE FUNCTION public.enforce_live_completion_photo() RETURNS trigger
    LANGUAGE plpgsql AS $body$
    BEGIN
      IF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
        IF NOT EXISTS (
          SELECT 1 FROM public.work_photos wp
          WHERE wp.order_location_id = NEW.id AND wp.order_id = NEW.order_id
            AND wp.photo_type = 'completed' AND wp.is_live_capture
            AND wp.capture_source = 'camera_live'
            AND wp.latitude IS NOT NULL AND wp.longitude IS NOT NULL
            AND wp.gps_accuracy_m IS NOT NULL AND wp.device_captured_at IS NOT NULL
            AND wp.uploaded_by IS NOT NULL AND NULLIF(trim(wp.captured_by_username),'') IS NOT NULL
        ) THEN
          RAISE EXCEPTION 'Live completion evidence is required.';
        END IF;
        NEW.progress_percent := 100;
        NEW.completed_date := COALESCE(NEW.completed_date, CURRENT_DATE);
      END IF;
      RETURN NEW;
    END;
    $body$;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='trg_order_locations_live_completion_photo'
                 AND tgrelid='public.order_locations'::regclass) THEN
    CREATE TRIGGER trg_order_locations_live_completion_photo BEFORE INSERT OR UPDATE OF status
      ON public.order_locations FOR EACH ROW EXECUTE FUNCTION public.enforce_live_completion_photo();
  END IF;
END;
$install$;

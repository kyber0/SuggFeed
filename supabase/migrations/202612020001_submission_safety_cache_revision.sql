BEGIN;

-- Visibility can change without changing the submission's workflow status.
CREATE OR REPLACE TRIGGER school_content_changed
AFTER INSERT OR DELETE OR UPDATE OF title,description,status,category_id,user_id,safety_state
ON public.submissions FOR EACH ROW EXECUTE FUNCTION public.bump_school_content_revision();

COMMIT;

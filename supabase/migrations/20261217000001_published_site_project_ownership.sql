BEGIN;

ALTER POLICY published_sites_owner_all ON public.published_sites
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1
      FROM public.builder_projects AS project
      WHERE project.id = published_sites.project_id
        AND project.user_id = published_sites.user_id
    )
  );

ALTER TABLE public.builder_projects
  ADD CONSTRAINT builder_projects_id_user_id_key UNIQUE (id, user_id);

-- Validate existing rows too: resolve any mismatched owners before deploying.
-- Keep the existing project_id uniqueness and delete cascade.
ALTER TABLE public.published_sites
  DROP CONSTRAINT published_sites_project_id_fkey,
  ADD CONSTRAINT published_sites_project_id_fkey
    FOREIGN KEY (project_id, user_id)
    REFERENCES public.builder_projects (id, user_id) ON DELETE CASCADE;

COMMIT;

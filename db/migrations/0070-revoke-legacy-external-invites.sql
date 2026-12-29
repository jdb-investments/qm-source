UPDATE public.external_members
SET json = jsonb_set(json, '{expiresAt}', to_jsonb((extract(epoch from now()) * 1000)::bigint), true)
WHERE coalesce(json->>'kind', '') NOT IN ('teammate', 'external');

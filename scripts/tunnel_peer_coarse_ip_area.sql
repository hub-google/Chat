-- Coarse IP area for active matched participants; never return the stored IP.
-- Existing browser IP lookup is approximate and can be manipulated by a client.
CREATE OR REPLACE FUNCTION chat_api_private.tunnel_coarse_ip_area(p_location text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE parts text[]; country text; area text;
BEGIN
  parts := pg_catalog.string_to_array(p_location, '／');
  country := pg_catalog.btrim(parts[1]);
  IF country IS NULL OR country !~ '^[[:alpha:] .’''-]{1,64}$' OR country IN ('無法判定','未知地區') THEN RETURN NULL; END IF;
  IF country IN ('台灣','臺灣','台湾','Taiwan') THEN
    country := '台灣';
    SELECT pg_catalog.replace(pg_catalog.replace(pg_catalog.btrim(part),'臺','台'),'县','縣') INTO area
      FROM pg_catalog.unnest(parts[2:3]) WITH ORDINALITY AS t(part,ord)
     WHERE pg_catalog.replace(pg_catalog.replace(pg_catalog.btrim(part),'臺','台'),'县','縣') IN
      ('台北市','新北市','基隆市','桃園市','新竹市','新竹縣','苗栗縣','台中市','彰化縣','南投縣','雲林縣','嘉義市','嘉義縣','台南市','高雄市','屏東縣','宜蘭縣','花蓮縣','台東縣','澎湖縣','金門縣','連江縣')
     ORDER BY ord LIMIT 1;
  ELSE
    area := pg_catalog.btrim(parts[2]);
    IF area IS NOT NULL AND (area !~ '^[[:alpha:] .’''-]{1,64}$' OR area = country OR area ~ '(區|区|[Dd]istrict|[Bb]orough)$') THEN area := NULL; END IF;
  END IF;
  RETURN CASE WHEN area IS NULL THEN country ELSE country || '・' || area END;
END;
$$;
REVOKE ALL ON FUNCTION chat_api_private.tunnel_coarse_ip_area(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION chat_api_private.get_peer_profile_with_location(p_match_id uuid)
RETURNS TABLE(gender varchar, age integer, city varchar, bio text, ip_area text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.gender, p.age, p.city, p.bio,
    CASE WHEN m.is_active AND NOT COALESCE(m.is_taken_over,false)
           AND p.location_updated_at IS NOT NULL
           AND p.location_updated_at >= m.created_at - interval '1 hour'
         THEN chat_api_private.tunnel_coarse_ip_area(p.last_ip_location_zh)
         ELSE NULL END
  FROM public.matches m JOIN public.profiles p ON p.id = ANY(m.participants)
  WHERE m.id = p_match_id AND auth.uid() IS NOT NULL
    AND auth.uid() = ANY(m.participants) AND p.id <> auth.uid()
    AND NOT public.is_banned()
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION chat_api_private.get_peer_profile_with_location(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION chat_api_private.get_peer_profile_with_location(uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.get_peer_profile_with_location(p_match_id uuid)
RETURNS TABLE(gender varchar, age integer, city varchar, bio text, ip_area text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT * FROM chat_api_private.get_peer_profile_with_location(p_match_id);
$$;
REVOKE ALL ON FUNCTION public.get_peer_profile_with_location(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_peer_profile_with_location(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';

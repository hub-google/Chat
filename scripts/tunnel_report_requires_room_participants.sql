ALTER POLICY "Users can create chat_reports" ON public.chat_reports TO authenticated WITH CHECK (
 (SELECT auth.uid()) = reporter_id
 AND NOT (SELECT public.is_banned())
 AND reporter_id <> target_id
 AND match_id IS NOT NULL
 AND EXISTS (
   SELECT 1 FROM public.matches m
   WHERE m.id = chat_reports.match_id
     AND chat_reports.reporter_id = ANY(m.participants)
     AND chat_reports.target_id = ANY(m.participants)
 )
);

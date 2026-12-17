alter table app.products add column if not exists offer jsonb;
notify pgrst, 'reload schema';

# Manual database updates

SQL bundles for applying migrations from the Supabase dashboard's SQL Editor
when the Supabase CLI isn't at hand (for example from a phone). Each file is
safe to run more than once and records its migrations in
`supabase_migrations.schema_migrations`, so a later `supabase db push` skips
them. The numbered files in `../migrations` stay the source of truth.

- `owner_alerts_116_117.sql` — owner WhatsApp alerts and owner replies
  (migrations 116 and 117).

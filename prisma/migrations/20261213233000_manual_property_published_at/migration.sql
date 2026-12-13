ALTER TABLE "manual_properties"
ADD COLUMN IF NOT EXISTS "published_at" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "manual_properties_status_source_type_published_at_id_idx"
ON "manual_properties"("status", "source_type", "published_at", "id");

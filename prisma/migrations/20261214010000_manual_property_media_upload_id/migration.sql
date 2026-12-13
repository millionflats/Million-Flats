ALTER TABLE "manual_property_media"
ADD COLUMN "upload_id" TEXT;

CREATE UNIQUE INDEX "manual_property_media_property_id_upload_id_key"
ON "manual_property_media"("property_id", "upload_id");

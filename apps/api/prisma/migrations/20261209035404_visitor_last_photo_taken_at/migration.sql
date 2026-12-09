-- AlterTable
ALTER TABLE "Visitor" ADD COLUMN "lastPhotoTakenAt" DATETIME;

-- A record with its photo still linked: when that photo was stored (D83).
-- One whose photo is already gone can't be told from one that never had
-- any, so it stays null.
UPDATE "Visitor"
SET "lastPhotoTakenAt" = (
  SELECT "createdAt" FROM "StoredFile" WHERE "StoredFile"."id" = "Visitor"."lastPhotoFileId"
)
WHERE "lastPhotoFileId" IS NOT NULL;

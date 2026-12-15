-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "closed_until" TIMESTAMP(3),
ADD COLUMN     "hours_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "hours_exceptions" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "opening_hours" JSONB NOT NULL DEFAULT '[]';


-- AlterTable
ALTER TABLE "battle_matches" ADD COLUMN     "language" TEXT,
ADD COLUMN     "metadata_json" JSONB,
ADD COLUMN     "mode" TEXT NOT NULL DEFAULT 'code',
ADD COLUMN     "problem_id" UUID;

-- AlterTable
ALTER TABLE "battle_problems" ADD COLUMN     "debug_config_json" JSONB,
ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "language" TEXT,
ADD COLUMN     "problem_type" TEXT NOT NULL DEFAULT 'code';

-- AlterTable
ALTER TABLE "battle_user_stats" ADD COLUMN     "debug_elo_rating" INTEGER NOT NULL DEFAULT 1000;

-- CreateIndex
CREATE INDEX "battle_matches_problem_id_idx" ON "battle_matches"("problem_id");

-- CreateIndex
CREATE INDEX "battle_matches_mode_status_idx" ON "battle_matches"("mode", "status");

-- CreateIndex
CREATE INDEX "battle_matches_event_id_mode_status_idx" ON "battle_matches"("event_id", "mode", "status");

-- CreateIndex
CREATE INDEX "battle_problems_problem_type_language_is_active_idx" ON "battle_problems"("problem_type", "language", "is_active");

-- CreateIndex
CREATE INDEX "battle_user_stats_debug_elo_rating_idx" ON "battle_user_stats"("debug_elo_rating");

-- AddForeignKey
ALTER TABLE "battle_matches" ADD CONSTRAINT "battle_matches_problem_id_fkey" FOREIGN KEY ("problem_id") REFERENCES "battle_problems"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "battle_problem_variants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "problem_id" UUID NOT NULL,
    "language" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "starter_code" TEXT NOT NULL,
    "worker_filename" TEXT NOT NULL,
    "worker_code" TEXT NOT NULL,
    "error_log" TEXT NOT NULL DEFAULT '',
    "symptoms_json" JSONB NOT NULL DEFAULT '[]',
    "public_examples_json" JSONB NOT NULL DEFAULT '[]',
    "baseline_passed" INTEGER NOT NULL DEFAULT 0,
    "bug_count" INTEGER NOT NULL DEFAULT 0,
    "time_limit_sec" INTEGER NOT NULL DEFAULT 4,
    "memory_limit_mb" INTEGER NOT NULL DEFAULT 128,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "battle_problem_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "battle_debug_cases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "problem_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "input_json" JSONB NOT NULL,
    "expected_json" JSONB NOT NULL,
    "tolerance" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "is_public" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "battle_debug_cases_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "battle_matches" ADD COLUMN "variant_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "battle_problem_variants_problem_id_language_key" ON "battle_problem_variants"("problem_id", "language");
CREATE INDEX "battle_problem_variants_language_is_active_idx" ON "battle_problem_variants"("language", "is_active");
CREATE INDEX "battle_problem_variants_problem_id_is_active_idx" ON "battle_problem_variants"("problem_id", "is_active");

CREATE UNIQUE INDEX "battle_debug_cases_problem_id_sort_order_key" ON "battle_debug_cases"("problem_id", "sort_order");
CREATE INDEX "battle_debug_cases_problem_id_is_public_sort_order_idx" ON "battle_debug_cases"("problem_id", "is_public", "sort_order");

CREATE INDEX "battle_matches_variant_id_idx" ON "battle_matches"("variant_id");

-- AddForeignKey
ALTER TABLE "battle_problem_variants" ADD CONSTRAINT "battle_problem_variants_problem_id_fkey" FOREIGN KEY ("problem_id") REFERENCES "battle_problems"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "battle_debug_cases" ADD CONSTRAINT "battle_debug_cases_problem_id_fkey" FOREIGN KEY ("problem_id") REFERENCES "battle_problems"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "battle_matches" ADD CONSTRAINT "battle_matches_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "battle_problem_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

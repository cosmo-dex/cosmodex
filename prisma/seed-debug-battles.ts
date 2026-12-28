import { Prisma, PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { ALL_DEBUG_PROBLEMS, type DebugProblemSeed } from './debug-problems';

const prisma = new PrismaClient();

async function seedDebugProblem(problem: DebugProblemSeed) {
  const existing = await prisma.battle_problems.findFirst({
    where: {
      task_id: problem.taskId,
      problem_type: 'debug',
    },
    select: { id: true },
  });

  const tagsJson = problem.tags as unknown as Prisma.InputJsonValue;
  const primaryVariant = problem.variants[0];
  const baseTimeLimitSec = primaryVariant?.timeLimitSec ?? 4;
  const baseMemoryLimitMb = primaryVariant?.memoryLimitMb ?? 128;

  const { problemId, variantSummary } = await prisma.$transaction(async (tx) => {
    let id: string;
    if (existing) {
      const updated = await tx.battle_problems.update({
        where: { id: existing.id },
        data: {
          title: problem.title,
          description: problem.description,
          difficulty: problem.difficulty,
          problem_type: 'debug',
          language: null,
          is_active: true,
          base_points: problem.basePoints,
          time_limit_sec: baseTimeLimitSec,
          memory_limit_mb: baseMemoryLimitMb,
          starter_codes_json: {},
          debug_config_json: Prisma.DbNull,
          tags_json: tagsJson,
        },
        select: { id: true },
      });
      id = updated.id;
    } else {
      const created = await tx.battle_problems.create({
        data: {
          task_id: problem.taskId,
          title: problem.title,
          description: problem.description,
          difficulty: problem.difficulty,
          problem_type: 'debug',
          language: null,
          is_active: true,
          base_points: problem.basePoints,
          time_limit_sec: baseTimeLimitSec,
          memory_limit_mb: baseMemoryLimitMb,
          starter_codes_json: {},
          debug_config_json: Prisma.DbNull,
          tags_json: tagsJson,
        },
        select: { id: true },
      });
      id = created.id;
    }

    const seededVariants: Array<{
      language: string;
      variantId: string;
      lineCount: number;
      examples: number;
    }> = [];

    for (const variant of problem.variants) {
      const row = await tx.battle_problem_variants.upsert({
        where: {
          problem_id_language: {
            problem_id: id,
            language: variant.language,
          },
        },
        update: {
          filename: variant.filename,
          description: variant.description ?? null,
          starter_code: variant.starterCode,
          worker_filename: variant.workerFilename,
          worker_code: variant.workerCode,
          error_log: variant.errorLog,
          symptoms_json: variant.symptoms as unknown as Prisma.InputJsonValue,
          public_examples_json: variant.publicExamples as unknown as Prisma.InputJsonValue,
          baseline_passed: variant.baselinePassed,
          bug_count: variant.bugCount,
          time_limit_sec: variant.timeLimitSec,
          memory_limit_mb: variant.memoryLimitMb,
          is_active: true,
          updated_at: new Date(),
        },
        create: {
          problem_id: id,
          language: variant.language,
          filename: variant.filename,
          description: variant.description ?? null,
          starter_code: variant.starterCode,
          worker_filename: variant.workerFilename,
          worker_code: variant.workerCode,
          error_log: variant.errorLog,
          symptoms_json: variant.symptoms as unknown as Prisma.InputJsonValue,
          public_examples_json: variant.publicExamples as unknown as Prisma.InputJsonValue,
          baseline_passed: variant.baselinePassed,
          bug_count: variant.bugCount,
          time_limit_sec: variant.timeLimitSec,
          memory_limit_mb: variant.memoryLimitMb,
          is_active: true,
        },
        select: { id: true },
      });

      seededVariants.push({
        language: variant.language,
        variantId: row.id,
        lineCount: variant.starterCode.trimEnd().split('\n').length,
        examples: variant.publicExamples.length,
      });
    }

    const activeLanguages = problem.variants.map((v) => v.language);
    await tx.battle_problem_variants.deleteMany({
      where: {
        problem_id: id,
        language: { notIn: activeLanguages },
      },
    });

    await tx.battle_debug_cases.deleteMany({
      where: { problem_id: id },
    });

    await tx.battle_debug_cases.createMany({
      data: problem.cases.map((c) => ({
        problem_id: id,
        sort_order: c.index,
        name: c.name,
        action: c.action,
        input_json: c.input as Prisma.InputJsonValue,
        expected_json: c.expected as Prisma.InputJsonValue,
        tolerance: c.tolerance ?? 0,
        is_public: c.isPublic,
      })),
    });

    // Remove legacy debug rows from battle_test_cases (code problems untouched).
    await tx.battle_test_cases.deleteMany({
      where: { problem_id: id },
    });

    return { problemId: id, variantSummary: seededVariants };
  });

  console.log(
    `✅ Seeded "${problem.title}" (${problem.taskId}, problem=${problemId}, ${problem.variants.length} variant(s), ${problem.cases.length} judge cases)`
  );
  for (const v of variantSummary) {
    console.log(
      `   ↳ [${v.language}] variant=${v.variantId} (${v.lineCount} lines, ${v.examples} public examples)`
    );
  }
}

async function seedLocalTestUsers() {
  if (process.env.NODE_ENV === 'production') {
    console.warn('⚠️ Skipping --with-local-users because NODE_ENV=production');
    return;
  }

  const localUsers = [
    { username: 'cadet_alpha', email: 'cadet_alpha@local.test' },
    { username: 'cadet_beta', email: 'cadet_beta@local.test' },
  ];

  const passwordHash = await bcrypt.hash('LocalDebugTest!2026', 10);

  for (const u of localUsers) {
    const user = await prisma.users.upsert({
      where: { email: u.email },
      update: {
        username: u.username,
        is_active: true,
        auth_provider: 'email',
        password_hash: passwordHash,
      },
      create: {
        username: u.username,
        email: u.email,
        password_hash: passwordHash,
        auth_provider: 'email',
        role: 'student',
        experience_level: 'Intermediate',
        is_active: true,
      },
      select: { id: true, username: true },
    });

    await prisma.battle_user_stats.upsert({
      where: { user_id: user.id },
      update: {},
      create: {
        user_id: user.id,
        elo_rating: 1000,
        mcq_elo_rating: 1000,
        debug_elo_rating: 1000,
      },
    });

    console.log(`✅ Local test user ready: ${user.username} (${u.email})`);
  }
}

async function main() {
  const withLocalUsers = process.argv.includes('--with-local-users');
  console.log('🐞 Seeding File Debugging Battle problems & variants...');
  for (const problem of ALL_DEBUG_PROBLEMS) {
    await seedDebugProblem(problem);
  }
  if (withLocalUsers) {
    await seedLocalTestUsers();
  }
  console.log('🎉 Debug Battle seed complete.');
}

main()
  .catch((err) => {
    console.error('❌ Error seeding Debug Battles:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

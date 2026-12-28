export type DebugLanguage = 'python' | 'javascript' | 'java' | 'cpp';

export interface DebugJudgeCase {
  index: number;
  name: string;
  isPublic: boolean;
  action: string;
  input: unknown;
  expected: unknown;
  tolerance?: number;
}

export interface PublicExampleSeed {
  index: number;
  name: string;
  input: string;
  expected: string;
}

export interface DebugVariantSeed {
  language: DebugLanguage;
  filename: string;
  description?: string;
  starterCode: string;
  workerFilename: string;
  workerCode: string;
  errorLog: string;
  symptoms: string[];
  publicExamples: PublicExampleSeed[];
  baselinePassed: number;
  bugCount: number;
  timeLimitSec: number;
  memoryLimitMb: number;
}

export interface DebugProblemSeed {
  taskId: string;
  title: string;
  description: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  basePoints: number;
  tags: string[];
  cases: DebugJudgeCase[];
  variants: DebugVariantSeed[];
}

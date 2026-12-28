import { MULTI_LANGUAGE_PROBLEMS } from './multi-language-base';
import { SPECIALIZED_PROBLEMS } from './specialized';
import type { DebugProblemSeed } from './types';

export * from './types';
export { MULTI_LANGUAGE_PROBLEMS, SPECIALIZED_PROBLEMS };

export const ALL_DEBUG_PROBLEMS: DebugProblemSeed[] = [
  ...MULTI_LANGUAGE_PROBLEMS,
  ...SPECIALIZED_PROBLEMS,
];

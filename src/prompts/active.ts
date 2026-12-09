// To switch versions: change the path on the import line below to point to the target version.
import * as version from './versions/v35';
import type { PlanShape } from '../agent/score-plan';

export const { AGENT_SYSTEM_PROMPT_OPENAI, AGENT_SYSTEM_PROMPT_EN } = version;

/** The writeScore plan shape the active version teaches; versions that declare none (up to v34) use 'sections'. */
export const PLAN_SHAPE: PlanShape = (version as { PLAN_SHAPE?: PlanShape }).PLAN_SHAPE ?? 'sections';

// Real-prompt eval: runs the actual session agent (system prompt of each
// prompt version, real tools, real loop) on eval cases and compares versions.
//
//   EVAL_REAL=1 npm run eval:real
//
// Environment (scripts/eval/.env is read; AI_GATEWAY_API_KEY also from .env.local):
//   EVAL_API_KEY / AI_GATEWAY_API_KEY   key for an OpenAI-compatible endpoint
//   EVAL_BASE_URL   default https://ai-gateway.vercel.sh/v1
//   EVAL_MODEL      default deepseek/deepseek-v4.1-flash
//   EVAL_VERSIONS   default v29,v30
//   EVAL_CASES      default TC-001,TC-004,TC-006,TC-013,...,TC-018
//   EVAL_LABEL      report name, default real-<date>
//
// Results go to scripts/eval/history/<label>.json and scripts/eval/review/<label>.md.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { SINGLE_TURN_CASES } from '../test-cases/single-turn';
import { RULE_SCORE_MAX, scoreRules } from '../evaluator';
import { createOpenAICaller } from './openai-caller';
import { runRealTurn, type RealTurnResult } from './real-agent';
import { analyzeScore } from '../../../src/agent/score-model';
import { findCodeWarnings } from '../../../src/agent/code-warnings';
import { validateCommittedCode } from '../../../src/agent/tools';
import { inspectTracks, queryLayerEvents } from '../../../src/services/strudel';
import { parseScore } from '../../../src/agent/parser';
import { STACCATO_RATIO, articulationRatio } from '../../../src/agent/performance-warnings';
import { getStrudelLoopCycles } from '../../../src/lib/strudel-timing';
import { instrumentationSections } from '../../../src/lib/arrangement-sections';

function readEnv(file: string, keys?: string[]) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1] in process.env || (keys && !keys.includes(match[1]))) continue;
    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}
readEnv(path.resolve('scripts/eval/.env'));
readEnv(path.resolve('.env.local'), ['AI_GATEWAY_API_KEY']);

const apiKey = process.env.EVAL_API_KEY || process.env.AI_GATEWAY_API_KEY || '';
const baseUrl = process.env.EVAL_BASE_URL || 'https://ai-gateway.vercel.sh/v1';
const model = process.env.EVAL_MODEL || 'deepseek/deepseek-v4.1-flash';
const versions = (process.env.EVAL_VERSIONS || 'v29,v30').split(',').map(v => v.trim()).filter(Boolean);
const caseIds = (process.env.EVAL_CASES || 'TC-001,TC-004,TC-006,TC-013,TC-014,TC-015,TC-016,TC-017,TC-018')
  .split(',').map(id => id.trim());
const label = process.env.EVAL_LABEL || `real-${new Date().toISOString().slice(0, 10)}`;
const enabled = process.env.EVAL_REAL === '1' && Boolean(apiKey);

interface CaseRun {
  caseId: string;
  version: string;
  result?: RealTurnResult;
  error?: string;
  ruleScore?: number;
  valid?: boolean;
  validationError?: string;
  shape?: string;
  trackForm?: string;
  /** Instrumentation sections the piece plays; 3+ offers the arrange view. */
  sections?: number;
  warnings?: number;
  /** Lowest per-track articulation ratio among pitched tracks (1 = fully connected). */
  legato?: number;
  /** Pitched tracks below the staccato threshold. */
  staccatoTracks?: number;
}

/** How connected the pitched lines are: the most dotted track, and how many fall below the threshold. */
async function measureArticulation(code: string): Promise<{ legato?: number; staccatoTracks: number }> {
  try {
    const cps = parseScore(code).cps ?? 0.5;
    const cycles = Math.min(64, Math.max(4, getStrudelLoopCycles(code)));
    const ratios = (await inspectTracks(code, cycles))
      .map(track => (track.notes ? articulationRatio(track.notes, cps) : undefined))
      .filter((ratio): ratio is number => ratio !== undefined);
    return {
      legato: ratios.length ? Math.min(...ratios) : undefined,
      staccatoTracks: ratios.filter(ratio => ratio < STACCATO_RATIO).length,
    };
  } catch {
    return { staccatoTracks: 0 };
  }
}

async function countSections(code: string): Promise<number> {
  try {
    const cycles = Math.min(256, getStrudelLoopCycles(code));
    return instrumentationSections(await queryLayerEvents(code, cycles), cycles).length;
  } catch {
    return 0;
  }
}

async function scoreRun(caseId: string, version: string, prompt: string, result: RealTurnResult): Promise<CaseRun> {
  const model = analyzeScore(result.code);
  const validation = result.code ? await validateCommittedCode(result.code, true) : { ok: false, error: 'no code' };
  return {
    caseId, version, result,
    ruleScore: scoreRules(result.code, [prompt]).total,
    valid: validation.ok,
    validationError: validation.ok ? undefined : validation.error,
    shape: model.shape,
    trackForm: model.trackForm,
    sections: result.code ? await countSections(result.code) : 0,
    warnings: findCodeWarnings(result.code).length,
    ...(result.code ? await measureArticulation(result.code) : { staccatoTracks: 0 }),
  };
}

function report(runs: CaseRun[]): string {
  const lines = [
    `# Real-prompt eval — ${label}`,
    '',
    `Model: \`${model}\` · versions: ${versions.join(', ')} · cases: ${caseIds.join(', ')}`,
    '',
    `| case | version | committed | valid | rule (/${RULE_SCORE_MAX}) | form | arrange sections | warnings | legato (min) | staccato tracks | strudelDocs | iterations | tokens in/out | seconds |`,
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const run of runs) {
    if (run.error || !run.result) {
      lines.push(`| ${run.caseId} | ${run.version} | error: ${run.error?.slice(0, 80)} | | | | | | | | | | | |`);
      continue;
    }
    const r = run.result;
    lines.push(`| ${run.caseId} | ${run.version} | ${r.committed ? 'yes' : 'no'} | ${run.valid ? 'yes' : 'no'} | ${run.ruleScore} | ${run.shape}${run.trackForm ? `/${run.trackForm}` : ''} | ${run.sections ?? '-'} | ${run.warnings} | ${run.legato?.toFixed(2) ?? '-'} | ${run.staccatoTracks ?? 0} | ${r.toolCalls.strudelDocs ?? 0} | ${r.iterations} | ${r.usage.inputTokens}/${r.usage.outputTokens} | ${(r.durationMs / 1000).toFixed(0)} |`);
  }
  lines.push('', '## Per version', '');
  for (const version of versions) {
    const done = runs.filter(run => run.version === version && run.result);
    const avg = (pick: (run: CaseRun) => number) => done.length ? (done.reduce((sum, run) => sum + pick(run), 0) / done.length) : 0;
    lines.push(`- **${version}**: ${done.length}/${caseIds.length} ran · committed ${done.filter(run => run.result!.committed).length} · valid ${done.filter(run => run.valid).length} · avg rule ${avg(run => run.ruleScore ?? 0).toFixed(1)}/${RULE_SCORE_MAX} · avg input tokens ${avg(run => run.result!.usage.inputTokens).toFixed(0)} · avg strudelDocs calls ${avg(run => run.result!.toolCalls.strudelDocs ?? 0).toFixed(2)} · avg warnings ${avg(run => run.warnings ?? 0).toFixed(2)} · avg staccato tracks ${avg(run => run.staccatoTracks ?? 0).toFixed(2)}`);
  }
  lines.push('', '## Code', '');
  for (const run of runs) {
    if (!run.result) continue;
    lines.push(`### ${run.caseId} · ${run.version}`, '', '```js', run.result.code, '```');
    if (run.validationError) lines.push('', `Validation: ${run.validationError}`);
    if (run.result.toolErrors.length) lines.push('', 'Tool errors during the run:', ...run.result.toolErrors.map(error => `- ${error}`));
    lines.push('');
  }
  return lines.join('\n');
}

describe.skipIf(!enabled)('real-prompt eval', () => {
  beforeAll(async () => {
    const { evalScope } = await import('@strudel/core');
    await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  });

  it('runs every case on every prompt version', async () => {
    const cases = SINGLE_TURN_CASES.filter(tc => caseIds.includes(tc.id));
    expect(cases.length).toBeGreaterThan(0);
    const runs: CaseRun[] = [];
    for (const tc of cases) {
      for (const version of versions) {
        const usage = { inputTokens: 0, outputTokens: 0, requests: 0 };
        const llm = createOpenAICaller({
          baseUrl, apiKey, model,
          onUsage: used => { usage.requests++; usage.inputTokens += used.inputTokens; usage.outputTokens += used.outputTokens; },
        });
        console.log(`▶ ${tc.id} ${version}`);
        try {
          const result = await runRealTurn({ instruction: tc.prompt, version, llm, usage, maxIter: 20, timeoutMs: 5 * 60_000 });
          runs.push(await scoreRun(tc.id, version, tc.prompt, result));
        } catch (error) {
          runs.push({ caseId: tc.id, version, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    fs.mkdirSync(path.resolve('scripts/eval/history'), { recursive: true });
    fs.mkdirSync(path.resolve('scripts/eval/review'), { recursive: true });
    fs.writeFileSync(path.resolve(`scripts/eval/history/${label}.json`), JSON.stringify({ label, model, versions, runs }, null, 2));
    fs.writeFileSync(path.resolve(`scripts/eval/review/${label}.md`), report(runs));
    console.log(`report: scripts/eval/review/${label}.md`);
  });
});

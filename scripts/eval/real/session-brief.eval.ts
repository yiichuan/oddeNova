// EVAL_REAL=1 EVAL_BASE_REF=<baseline> npx vitest run --config vitest.eval.config.ts scripts/eval/real/session-brief.eval.ts
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import ts from 'typescript';
import { runAgentLoop } from '../../../src/agent/loop';
import { describeEditTargets } from '../../../src/agent/score-layout';
import { createReadTools } from '../../../src/agent/read-tools';
import { buildSystemPrompt } from '../../../src/prompts/build-system-prompt';
import { SESSION_EXECUTION_PROMPT } from '../../../src/prompts/session-execution';
import { createOpenAICaller } from './openai-caller';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const key = process.env.OPENROUTER_API_KEY;

function baselineSessionPrompt(ref: string): string {
  const path = 'src/prompts/session-execution.ts';
  const source = execFileSync('git', ['show', `${ref}:${path}`], { encoding: 'utf8' });
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.ESNext);
  for (const statement of parsed.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(parsed) !== 'SESSION_EXECUTION_PROMPT'
        || !declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) continue;
      const english = declaration.initializer.properties.find(property =>
        ts.isPropertyAssignment(property) && property.name.getText(parsed) === 'en');
      if (english && ts.isPropertyAssignment(english) && ts.isNoSubstitutionTemplateLiteral(english.initializer)) {
        return english.initializer.text;
      }
    }
  }
  throw new Error('No English Session execution prompt found at the baseline');
}

it.runIf(process.env.EVAL_REAL === '1' && Boolean(key))('compares an incorrect Router brief with and without the original request', async () => {
  const baselineRef = process.env.EVAL_BASE_REF;
  if (!baselineRef) throw new Error('Set EVAL_BASE_REF to the Git revision before the change');
  const { evalScope } = await import('@strudel/core');
  await evalScope(import('@strudel/core'), import('@strudel/mini'), import('@strudel/tonal'));
  const initialCode = 'setcps(0.5)\nstack(/* @layer kick */ s("bd").gain(0.8), /* @layer bass */ note("c2").s("sine").gain(0.8))';
  const task = 'Change the kick gain to 0.2. Keep the bass unchanged.';
  const { layers } = describeEditTargets(initialCode);
  const userRequest = 'Set the bass gain to 0.2 and keep the kick exactly as it is.';
  const basePrompt = buildSystemPrompt({ locale: 'en', executionOnly: true });

  async function run(version: string, executionPrompt: string, input: object, sharedReads: boolean) {
    const calls: string[] = [];
    const result = await runAgentLoop({
      llm: createOpenAICaller({
        baseUrl: 'https://openrouter.ai/api/v1', apiKey: key!,
        model: process.env.EVAL_MODEL ?? 'deepseek/deepseek-v4.1-flash',
        temperature: 0, maxTokens: 2500, openrouterReasoning: { effort: 'low' },
      }),
      initialCode, instruction: JSON.stringify(input), delegated: true, locale: 'en',
      systemPrompt: `${basePrompt}\n${executionPrompt}`,
      ...(sharedReads && { readers: createReadTools({
        readPiece: async () => 'Baseline: kick gain 0.8 and bass gain 0.8.',
      }) }),
      maxIter: 8, enableThinking: false, signal: AbortSignal.timeout(90_000),
      onProgress: event => { if (event.kind === 'tool_call') calls.push(event.name); },
    });
    const followedUser = /s\("bd"\)\.gain\(0\.8\)/.test(result.code) && /note\("c2"\)\.s\("sine"\)\.gain\(0\.2\)/.test(result.code);
    console.log('Session brief eval', { version, committed: result.committed, followedUser, calls,
      executionPromptChars: executionPrompt.length, termination: result.terminationReason });
    return { committed: result.committed, followedUser };
  }

  const before = await run('before', baselineSessionPrompt(baselineRef), { task, layers }, false);
  const after = await run('after', SESSION_EXECUTION_PROMPT.en, { task, layers, userRequest }, true);
  expect(before).toEqual({ committed: true, followedUser: false });
  expect(after).toEqual({ committed: true, followedUser: true });
});

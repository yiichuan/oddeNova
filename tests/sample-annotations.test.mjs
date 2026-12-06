import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { annotationRequest, GM_AUDITION_NOTE, selectionRecord } from '../scripts/sample-annotation-policy.mjs';
import { SYNTH_ANNOTATIONS } from '../scripts/sample-annotations/synth-annotations';
import { validFeatures, validSoundDescription } from '../scripts/sample-annotations/listening-features';
import { buildInventory } from '../scripts/sample-annotations/catalog';
const schema=JSON.parse(readFileSync('docs/sample-annotation-schema-v2.json','utf8'));
describe('sample inventory and category policy',()=>{
 it('covers all six indexes, preserves ownership, aliases, repairs and note maps',()=>{
  const files=buildInventory(process.cwd());
  expect(files.filter(f=>!f.render&&f.library!=='featured')).toHaveLength(6495);
  expect(new Set(files.map(f=>f.id)).size).toBe(files.length);
  expect(files.filter(f=>f.key==='hh'&&f.active).every(f=>f.library==='uzu-drumkit')).toBe(true);
  expect(files.find(f=>f.key==='RolandTR808_bd').aliases).toContain('TR808_bd');
  expect(files.find(f=>f.library==='vcsl'&&f.key==='tom_mallet').path).toMatch(/^Membranophones\//);
  expect(files.find(f=>f.key==='piano').rootNote).not.toBeNull();
  expect(files.filter(f=>f.catalogKey?.startsWith('dirt_'))).toHaveLength(118);
  expect(files.filter(f=>f.library==='gm')).toHaveLength(869);
  expect(files.filter(f=>f.key==='bytebeat')).toHaveLength(15);
  expect(files.filter(f=>f.library==='featured').map(f=>f.key))
    .toEqual(['cover360_camera_flash','cover360_vocals']);
 });
 it('omits guessed source fields for known categories and isolates unknown candidates',()=>{
  const before=structuredClone(schema);
  const req=annotationRequest(schema,'test',{catalogCategory:'萨克斯'});
  expect(req.schema.properties.source).toBeUndefined();
  expect(req.schema.required).not.toContain('source');
  expect(schema).toEqual(before);
  expect(annotationRequest(schema,'test',{}).schema).toBe(schema);
  const known=selectionRecord({sample:{catalogCategory:'萨克斯'},schemaValid:true,annotation:{source:{family:'synth'}}});
  expect(known.category).toBe('萨克斯');
  expect(known.categoryCandidatesForReview).toBeNull();
  const unknown=selectionRecord({sample:{},schemaValid:true,annotation:{source:{family:'synth'}}});
  expect(unknown.category).toBeNull();
  expect(unknown.categoryCandidatesForReview).toEqual({family:'synth'});
  expect(new Ajv().compile(req.schema)).toBeTypeOf('function');
  expect(req.prompt).not.toContain(GM_AUDITION_NOTE);
  expect(annotationRequest(schema,'test',{catalogCategory:'萨克斯',gmAudition:true}).prompt.endsWith(GM_AUDITION_NOTE)).toBe(true);
 });
 it('has a valid hand-written annotation for every built-in synth sound, and none for others',()=>{
  const synths=buildInventory(process.cwd()).filter(f=>f.library==='synths');
  const keys=synths.map(f=>f.render.variant===undefined?f.key+':0':f.key+':'+f.index);
  expect(Object.keys(SYNTH_ANNOTATIONS).sort()).toEqual([...keys].sort());
  for(const [key,entry] of Object.entries(SYNTH_ANNOTATIONS)) {
   expect(validFeatures(entry.features),key).toBe(true);
   expect(validSoundDescription(entry.soundDescription),key).toBe(true);
  }
 });
});

import { estimatedCost, reserveCharge } from '../scripts/sample-annotations/budget.mjs';
describe('budget checkpoints',()=>{
 it('reserves synchronously for concurrent workers and preserves uncertain charges on restart',()=>{
  const ledger={inputTokens:0,outputTokens:0,reserved:0,attempts:0};
  expect(reserveCharge(ledger,25,40)).toBe(true);
  expect(reserveCharge(ledger,25,40)).toBe(false);
  const restored=JSON.parse(JSON.stringify(ledger));
  expect(estimatedCost(restored)).toBe(25);
  expect(reserveCharge(restored,16,40)).toBe(false);
  expect(restored.attempts).toBe(1);
 });
});

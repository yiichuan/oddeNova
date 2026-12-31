import { describe, expect, it } from 'vitest';
import { mergeReasoningDetails, type ReasoningDetail } from '../reasoning-details';

describe('mergeReasoningDetails', () => {
  it('appends text and summaries by index and takes other fields as they come', () => {
    const details: ReasoningDetail[] = [];
    mergeReasoningDetails(details, [{ type: 'reasoning.summary', index: 0, summary: 'A' }]);
    mergeReasoningDetails(details, [{ type: 'reasoning.summary', index: 0, summary: 'B', format: 'x' }]);
    mergeReasoningDetails(details, [{ type: 'reasoning.text', text: 'no index' }]);
    mergeReasoningDetails(details, undefined);
    mergeReasoningDetails(details, [null, 'junk']);
    expect(details).toEqual([
      { type: 'reasoning.summary', index: 0, summary: 'AB', format: 'x' },
      { type: 'reasoning.text', index: 1, text: 'no index' },
    ]);
  });
});

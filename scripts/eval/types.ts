// scripts/eval/types.ts
// 所有共享接口，无外部依赖

// ── 测试用例 ──────────────────────────────────────────────
export interface SingleTurnCase {
  id: string;                    // "TC-001"
  name: string;
  category: string;              // "风格/情绪类" | "技术细节类" | ...
  prompt: string;
  expectedDimensions: string[];  // 期望覆盖的维度
}

export type MultiTurnType = 'progressive' | 'style-transfer' | 'fuzzy-feedback';

export interface MultiTurnCase {
  id: string;           // "MT-A-001"
  name: string;
  type: MultiTurnType;
  turns: Array<{
    userMessage: string;
    checkpoints?: string[];  // 本轮期望行为
  }>;
}

export interface RuleScore {
  total: number;
  breakdown: Record<string, { pass: boolean; score: number; detail?: string }>;
}

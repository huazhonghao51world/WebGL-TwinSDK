export interface AgentStepLike { name: string; args?: Record<string, unknown>; ok: boolean; result?: unknown; ms?: number }
export declare const STEP_LABELS: Record<string, string>;
export declare function describeStep(step: AgentStepLike): string;
export declare const RATING_OPTIONS: Array<{ value: 'satisfied' | 'partial' | 'unsatisfied'; label: string }>;
export declare const REASON_OPTIONS: Array<{ value: 'not_executed' | 'wrong_result' | 'misunderstood' | 'incomplete' | 'slow' | 'other'; label: string }>;
export declare function toolLabel(name: string): string;

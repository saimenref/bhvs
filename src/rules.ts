/**
 * Detection rules for promotional / gambling-related artifacts in a Markdown
 * corpus. Every rule is compiled once at module load; invalid patterns raise
 * `OptionsError` instead of crashing at match time.
 */

import { OptionsError } from './errors.ts';

export type RuleSeverity = 'low' | 'medium' | 'high';

export interface RuleDefinition {
  /** Stable identifier used in findings and reports. */
  readonly id: string;
  /** Human-readable description (Chinese to match the corpus). */
  readonly description: string;
  readonly severity: RuleSeverity;
  /** Source pattern; must be a valid JS RegExp without the `g` flag. */
  readonly pattern: string;
  readonly flags: string;
}

export interface CompiledRule {
  readonly id: string;
  readonly description: string;
  readonly severity: RuleSeverity;
  readonly regex: RegExp;
}

const RULE_DEFINITIONS: readonly RuleDefinition[] = [
  {
    id: 'url',
    description: '外链地址（含变形域名与 IP）',
    severity: 'medium',
    pattern: String.raw`(?:https?://|www\.)[^\s<>"'()]+|(?:[a-z0-9-]+\.)+(?:cc|vip|com|net|cn|top|xyz|club|app)(?:/[^\s]*)?`,
    flags: 'gi',
  },
  {
    id: 'gambling-brand',
    description: '博彩/彩票平台关键词',
    severity: 'high',
    pattern: '汇彩网|金满地|鸿发国际|恒信彩|极速飞艇|快3|pc28|加拿大28|幸运飞艇|大发快三|黑彩|购彩|投注|彩票',
    flags: 'gi',
  },
  {
    id: 'mentor-promotion',
    description: '导师带赚/包赔话术',
    severity: 'high',
    pattern: '导师.{0,8}(?:带赚|一对一带|包赔|计划|回血|上岸)|金牌团队|包赚包赔|两期必中|稳赚|必中|胜率\\s*\\d+%',
    flags: 'gi',
  },
  {
    id: 'deposit-incentive',
    description: '充值返利/开户诱导',
    severity: 'high',
    pattern: '首存|存款3送|返利|返佣|点击注册|点击开户|免费开户|注册即|存款\\d+送',
    flags: 'gi',
  },
  {
    id: 'instant-messaging',
    description: '站外私聊引流',
    severity: 'medium',
    pattern: '加(?:导师|老师)?微信|微聊好友|QQ群|微信群|加导师',
    flags: 'gi',
  },
  {
    id: 'obfuscation',
    description: '隐藏字符/组合音标/数学字母混淆',
    severity: 'low',
    pattern: '[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\uFEFF\\u00AD\\u061C\\u0300-\\u036F\\u{1D400}-\\u{1D7FF}]',
    flags: 'gu',
  },
];

/** Validate and compile a single rule definition. */
export function compileRule(definition: RuleDefinition): CompiledRule {
  if (definition.pattern.length === 0) {
    throw new OptionsError(`rule "${definition.id}" has an empty pattern`);
  }
  if (definition.flags.includes('g') || definition.flags.includes('y')) {
    throw new OptionsError(`rule "${definition.id}" must not use global or sticky flags`);
  }
  let regex: RegExp;
  try {
    regex = new RegExp(definition.pattern, definition.flags);
  } catch (cause) {
    throw new OptionsError(`rule "${definition.id}" has an invalid pattern`, cause);
  }
  return {
    id: definition.id,
    description: definition.description,
    severity: definition.severity,
    regex,
  };
}

/** Default rule set, validated eagerly. */
export const DEFAULT_RULES: readonly CompiledRule[] = RULE_DEFINITIONS.map(compileRule);

/** Validate an optional user-supplied rule list. */
export function validateRules(rules: unknown): readonly CompiledRule[] {
  if (rules === undefined) return DEFAULT_RULES;
  if (!Array.isArray(rules)) {
    throw new OptionsError('rules must be an array of rule definitions');
  }
  if (rules.length === 0) {
    throw new OptionsError('rules must not be empty');
  }
  return rules.map((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new OptionsError(`rules[${index}] must be an object`);
    }
    const candidate = item as Partial<RuleDefinition>;
    if (typeof candidate.id !== 'string' || candidate.id.trim().length === 0) {
      throw new OptionsError(`rules[${index}].id must be a non-empty string`);
    }
    if (typeof candidate.description !== 'string') {
      throw new OptionsError(`rules[${index}].description must be a string`);
    }
    if (candidate.severity !== 'low' && candidate.severity !== 'medium' && candidate.severity !== 'high') {
      throw new OptionsError(`rules[${index}].severity must be low, medium or high`);
    }
    if (typeof candidate.pattern !== 'string') {
      throw new OptionsError(`rules[${index}].pattern must be a string`);
    }
    if (candidate.flags !== undefined && typeof candidate.flags !== 'string') {
      throw new OptionsError(`rules[${index}].flags must be a string`);
    }
    return compileRule({
      id: candidate.id,
      description: candidate.description,
      severity: candidate.severity,
      pattern: candidate.pattern,
      flags: candidate.flags ?? 'gi',
    });
  });
}

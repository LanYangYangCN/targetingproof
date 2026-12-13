// 配置解析与规范化。
//
// 一个刻意的取舍：**不认识的顶层字段一律报错**，而不是忽略。
// 忽略的代价是「你以为被检查了」——例如把 rollout 写成 `"rollouts"`，
// 工具会安静地把它当成一条没有变体的规则，然后报一堆下游症状。
// 宁可让第一次运行就红，也不要让它绿得没有依据。
import { buildDomain, DomainError } from './universe.mjs';
import { rolloutForm, RolloutError } from './rollout.mjs';
import { WhenError, conditionsOf } from './when.mjs';

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

const FLAG_KEYS = new Set(['flag', 'salt', 'buckets', 'attributes', 'variants', 'default', 'rules', 'meta']);
const BUNDLE_KEYS = new Set(['flags', 'layers', 'meta']);
const RULE_KEYS = new Set(['id', 'when', 'variant', 'rollout', 'note']);

export const DEFAULT_BUCKETS = 10000;

export function parseConfig(text, source = '<stdin>') {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new ConfigError(`${source} 不是合法 JSON：${e.message}`);
  }
  return normalizeConfig(raw, source);
}

export function normalizeConfig(raw, source = '<config>') {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError(`${source} 顶层必须是对象`);
  }
  let flags;
  let layers = [];
  if (Array.isArray(raw.flags)) {
    for (const k of Object.keys(raw)) {
      if (!BUNDLE_KEYS.has(k)) throw new ConfigError(`bundle 里有不认识的字段 ${k}（只认 flags / layers / meta）`);
    }
    flags = raw.flags;
    layers = raw.layers ?? [];
    if (!Array.isArray(layers)) throw new ConfigError('layers 必须是数组');
  } else {
    for (const k of Object.keys(raw)) {
      if (!FLAG_KEYS.has(k)) throw new ConfigError(`flag 里有不认识的字段 ${k}`);
    }
    flags = [raw];
  }
  if (flags.length === 0) throw new ConfigError('至少要有一个 flag');

  const seen = new Set();
  const normalized = flags.map((f, i) => normalizeFlag(f, i, source));
  for (const f of normalized) {
    if (seen.has(f.flag)) throw new ConfigError(`flag 名重复：${f.flag}`);
    seen.add(f.flag);
  }

  const normLayers = layers.map((l, i) => {
    if (l === null || typeof l !== 'object' || Array.isArray(l)) throw new ConfigError(`layers[${i}] 必须是对象`);
    if (typeof l.name !== 'string' || l.name === '') throw new ConfigError(`layers[${i}].name 必须是非空字符串`);
    if (!Array.isArray(l.flags) || l.flags.length < 2) throw new ConfigError(`layers[${i}].flags 至少要有两个 flag`);
    for (const name of l.flags) {
      if (!seen.has(name)) throw new ConfigError(`layers[${i}] 引用了不存在的 flag：${name}`);
    }
    return { name: l.name, flags: [...l.flags] };
  });

  return { source, flags: normalized, layers: normLayers };
}

function normalizeFlag(raw, index, source) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError(`${source}: flags[${index}] 必须是对象`);
  }
  if (typeof raw.flag !== 'string' || raw.flag === '') throw new ConfigError(`flags[${index}].flag 必须是非空字符串`);
  const name = raw.flag;

  const salt = raw.salt === undefined ? name : raw.salt;
  if (typeof salt !== 'string' || salt === '') throw new ConfigError(`${name}.salt 必须是非空字符串`);

  const buckets = raw.buckets === undefined ? DEFAULT_BUCKETS : raw.buckets;
  if (!Number.isInteger(buckets) || buckets < 2) throw new ConfigError(`${name}.buckets 必须是 >= 2 的整数`);

  const variants = raw.variants;
  if (!Array.isArray(variants) || variants.length === 0) throw new ConfigError(`${name}.variants 必须是非空数组`);
  const vSeen = new Set();
  for (const v of variants) {
    if (typeof v !== 'string' || v === '') throw new ConfigError(`${name}.variants 里有非字符串或空字符串`);
    if (vSeen.has(v)) throw new ConfigError(`${name}.variants 里 ${v} 重复`);
    vSeen.add(v);
  }

  let def;
  if (raw.default !== undefined) {
    if (typeof raw.default !== 'string') throw new ConfigError(`${name}.default 必须是字符串`);
    def = raw.default;
  }

  const domain = buildDomain(raw.attributes);

  const rawRules = raw.rules === undefined ? [] : raw.rules;
  if (!Array.isArray(rawRules)) throw new ConfigError(`${name}.rules 必须是数组`);
  const rules = rawRules.map((r, i) => normalizeRule(r, i, name, buckets));

  return { flag: name, salt, buckets, domain, variants: [...variants], default: def, rules };
}

function normalizeRule(raw, index, flagName, buckets) {
  const where = `${flagName}.rules[${index}]`;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError(`${where} 必须是对象`);
  for (const k of Object.keys(raw)) {
    if (!RULE_KEYS.has(k)) throw new ConfigError(`${where} 有不认识的字段 ${k}`);
  }
  const id = raw.id === undefined ? `r${index + 1}` : raw.id;
  if (typeof id !== 'string' || id === '') throw new ConfigError(`${where}.id 必须是非空字符串`);

  let when;
  try {
    when = conditionsOf(raw.when);
  } catch (e) {
    if (e instanceof WhenError) throw new ConfigError(`${where}.when：${e.message}`);
    throw e;
  }

  const hasVariant = raw.variant !== undefined;
  const hasRollout = raw.rollout !== undefined;
  if (hasVariant === hasRollout) throw new ConfigError(`${where} 必须且只能有 variant 或 rollout 之一`);

  if (hasVariant) {
    if (typeof raw.variant !== 'string' || raw.variant === '') throw new ConfigError(`${where}.variant 必须是非空字符串`);
    return { id, index, when: raw.when ?? {}, kind: 'variant', variant: raw.variant, rollout: null };
  }

  try {
    rolloutForm(raw.rollout);
  } catch (e) {
    if (e instanceof RolloutError) throw new ConfigError(`${where}.rollout：${e.message}`);
    throw e;
  }
  for (const [j, item] of raw.rollout.entries()) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new ConfigError(`${where}.rollout[${j}] 必须是对象`);
    }
    if (typeof item.variant !== 'string' || item.variant === '') {
      throw new ConfigError(`${where}.rollout[${j}].variant 必须是非空字符串`);
    }
  }
  return { id, index, when: raw.when ?? {}, kind: 'rollout', variant: null, rollout: raw.rollout, buckets };
}

export { DomainError, RolloutError, WhenError };

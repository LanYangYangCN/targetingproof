// 条件匹配，以及「条件本身有没有问题」的静态判定。
//
// 匹配语义只有两条，必须写死在这里、并且被测试锁住：
//   1. 值是字符串 "*"       → 该属性不设限（连 <other> 也匹配）
//   2. 值是字符串数组        → 该属性必须命中其中之一（<other> 只能被 "*" 命中）
//
// 第 2 条是这个工具能给出「死规则」结论的前提：<other> 代表所有未声明取值，
// 一条只列了具体取值的规则，对 <other> 是不匹配的——这正是漏声明取值的典型症状。
import { OTHER, DomainError } from './universe.mjs';

export class WhenError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WhenError';
  }
}

export function isWildcard(spec) {
  return spec === '*';
}

/** 归一化成 [{ attr, values: '*' | string[] }]，顺序按属性名排序保证确定性。 */
export function conditionsOf(when) {
  if (when === undefined || when === null) return [];
  if (typeof when !== 'object' || Array.isArray(when)) {
    throw new WhenError('when 必须是一个对象：{ 属性名: "*" | [取值...] }');
  }
  const out = [];
  for (const attr of Object.keys(when).sort()) {
    const spec = when[attr];
    if (isWildcard(spec)) {
      out.push({ attr, values: '*' });
      continue;
    }
    if (!Array.isArray(spec)) {
      throw new WhenError(`when.${attr} 必须是 "*" 或字符串数组`);
    }
    for (const v of spec) {
      if (typeof v !== 'string' || v === '') throw new WhenError(`when.${attr} 里有非字符串或空字符串取值`);
      if (v === '*') throw new WhenError(`when.${attr} 的数组里不能出现 "*"（通配要写成 when.${attr}: "*"）`);
      if (v === OTHER) throw new WhenError(`when.${attr} 里不能显式写哨兵值`);
    }
    out.push({ attr, values: [...spec].sort() });
  }
  return out;
}

export function matchWhen(when, ctx) {
  for (const { attr, values } of conditionsOf(when)) {
    if (values === '*') continue;
    if (!values.includes(ctx[attr])) return false;
  }
  return true;
}

/**
 * 静态诊断，三个互相独立的信号：
 *   undeclaredAttrs  —— 属性名不在域里（TP032）
 *   undeclaredValues —— 取值不在该属性的声明集合里（TP010）
 *   emptyValues      —— 某属性的取值列表是空的（TP011）
 */
export function diagnoseWhen(when, domain) {
  const undeclaredAttrs = [];
  const undeclaredValues = [];
  const emptyValues = [];
  for (const { attr, values } of conditionsOf(when)) {
    if (!Object.hasOwn(domain.values, attr)) {
      undeclaredAttrs.push(attr);
      continue;
    }
    if (values === '*') continue;
    if (values.length === 0) {
      emptyValues.push(attr);
      continue;
    }
    const known = new Set(domain.values[attr]);
    for (const v of values) {
      if (!known.has(v)) undeclaredValues.push({ attr, value: v });
    }
  }
  return { undeclaredAttrs, undeclaredValues, emptyValues };
}

/** 条件是否对域中任何上下文都不成立（只做必要条件判断，不枚举）。 */
export function isUnsatisfiable(when, domain) {
  const d = diagnoseWhen(when, domain);
  return d.emptyValues.length > 0 || d.undeclaredAttrs.length > 0 || d.undeclaredValues.length > 0;
}

export function assertWhenObject(when) {
  if (when !== undefined && when !== null && (typeof when !== 'object' || Array.isArray(when))) {
    throw new DomainError('when 必须是对象');
  }
}

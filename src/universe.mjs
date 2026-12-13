// 域的构造：把「属性 → 声明取值」变成一个**封闭**的有限上下文集合。
//
// 整个项目的证明力都来自这里。抽样证明不了「这条规则永远匹配不到」，
// 但一个封闭的有限域可以：只要域真的覆盖了所有可能出现的上下文，
// 「匹配集为空」就是定理，不是测试结果。
//
// 封闭的办法是给每个属性追加一个哨兵值 OTHER，代表「声明的取值之外的一切」。
// 于是 attributes.country = ["CN","US"] 的域是 {CN, US, <other>}，
// 而规则里的 "*" 同时匹配这三者。任何真实用户都必然落在这三类之一。
//
// 代价也要说清楚：如果 attributes 漏了一个线上真会出现的取值，
// 那个取值会被折叠进 OTHER——所以 TP010 必须在域构造之前把这种不一致拦下来。
export const OTHER = '\u0000';

export const OTHER_LABEL = '<other>';

export class DomainError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DomainError';
  }
}

export function labelOf(value) {
  return value === OTHER ? OTHER_LABEL : value;
}

/** attributes: { country: ["CN","US"], plan: ["free","pro"] } */
export function buildDomain(attributes) {
  if (attributes === undefined || attributes === null) {
    return { names: [], values: {}, size: 1 };
  }
  if (typeof attributes !== 'object' || Array.isArray(attributes)) {
    throw new DomainError('attributes 必须是一个对象：{ 属性名: [取值...] }');
  }
  const names = Object.keys(attributes).sort();
  const values = {};
  for (const name of names) {
    const list = attributes[name];
    if (!Array.isArray(list)) {
      throw new DomainError(`attributes.${name} 必须是数组`);
    }
    const seen = new Set();
    for (const v of list) {
      if (typeof v !== 'string' || v === '') {
        throw new DomainError(`attributes.${name} 里有非字符串或空字符串取值`);
      }
      if (v === OTHER) throw new DomainError(`attributes.${name} 不能显式声明 ${OTHER_LABEL}`);
      if (seen.has(v)) throw new DomainError(`attributes.${name} 里取值 ${v} 重复`);
      seen.add(v);
    }
    // 即使声明是空数组，域里仍有 OTHER 这一格：规则可能用 "*" 匹配到它
    values[name] = [...list, OTHER];
  }
  let size = 1;
  for (const name of names) size *= values[name].length;
  return { names, values, size };
}

/**
 * 按属性顺序做笛卡尔积，第一个属性最外层。
 * 顺序必须确定：报告里的「示例上下文」要能复现，否则每次跑出来的 witness 不一样。
 */
export function enumerateDomain(domain) {
  const { names, values } = domain;
  let out = [{}];
  for (const name of names) {
    const next = [];
    for (const ctx of out) {
      for (const v of values[name]) next.push({ ...ctx, [name]: v });
    }
    out = next;
  }
  return out;
}

/** 域太大时不许退化成抽样——退化了就不是证明，只是换了个说法的测试。 */
export class DomainTooLarge extends Error {
  constructor(size, limit) {
    super(`域的上下文数 ${size} 超过上限 ${limit}`);
    this.name = 'DomainTooLarge';
    this.size = size;
    this.limit = limit;
  }
}

export function domainContexts(domain, { limit = 1_000_000 } = {}) {
  if (domain.size > limit) throw new DomainTooLarge(domain.size, limit);
  return enumerateDomain(domain);
}

/** country=CN, plan=pro —— 报告里的 witness 统一用这个形式。 */
export function formatContext(ctx, domain) {
  const names = domain ? domain.names : Object.keys(ctx).sort();
  if (names.length === 0) return '（空上下文）';
  return names.map((n) => `${n}=${labelOf(ctx[n])}`).join(', ');
}

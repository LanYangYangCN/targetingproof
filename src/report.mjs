// 渲染器：只排版，不判断。
//
// 文案由分析器随数据一起生成（finding.headline / finding.lines），这里只负责缩进与对齐。
// 这样做的代价是 finding 对象里同时有结构化 detail 和渲染好的句子；收益是
// 「屏幕上的那一行」不依赖任何键名约定——本项目最怕的就是键名对不上导致某一行静默消失。
import { RULES, ruleOf } from './rules.mjs';
import { VERSION, TOOL } from './version.mjs';

const SEV_WIDTH = 11;

export function domainLabel(domain) {
  return domain.names.length === 0 ? '（无属性）' : domain.names.join('×');
}

function flagHeader(r) {
  const f = r.flag;
  return [
    `flag ${f.flag}`,
    `  域 ${domainLabel(f.domain)} = ${r.total} 个上下文`,
    `  桶 ${f.buckets} · 变体 ${f.variants.join(', ')} · 默认 ${f.default === undefined ? '（无）' : f.default} · 规则 ${f.rules.length} 条`,
  ];
}

function findingLines(f) {
  const out = [`  ${f.severity.padEnd(SEV_WIDTH)} ${f.code} ${f.headline}`];
  for (const line of f.lines) out.push(`    ${line}`);
  return out;
}

export function renderCheck({ result, verdict, counts, exitCode }) {
  const out = [`${TOOL} ${VERSION} · check`, `配置 ${result.source}`, ''];
  // 只认 result.findings 一份清单，按 flagIndex 分组打印。
  // 早先的写法是遍历 result.flags[i].findings，结果跨 flag 的发现（盐冲突/互斥组）
  // 进了计数却没进正文——屏幕上说 2 个问题，正文一行都没有。
  result.flags.forEach((r, i) => {
    out.push(...flagHeader(r));
    for (const f of result.findings) {
      if (f.flagIndex !== i) continue;
      out.push(...findingLines(f));
    }
    out.push('');
  });
  const total = result.findings.length;
  out.push(
    `判定 ${verdict} · 问题 ${total} 个（critical ${counts.critical} / error ${counts.error} / warn ${counts.warn} / info ${counts.info} / undecidable ${counts.undecidable}）· 退出码 ${exitCode}`,
  );
  return `${out.join('\n')}\n`;
}

export function renderJson({ result, verdict, counts, exitCode }) {
  const payload = {
    tool: TOOL,
    version: VERSION,
    source: result.source,
    flags: result.flags.map((r) => ({
      flag: r.flag.flag,
      salt: r.flag.salt,
      buckets: r.flag.buckets,
      variants: r.flag.variants,
      default: r.flag.default ?? null,
      domain: { names: r.flag.domain.names, size: r.flag.domain.size },
      rules: r.flag.rules.length,
      reachable: r.reachable.filter((x) => x.fresh.length > 0).length,
    })),
    layers: result.layers,
    findings: result.findings.map((f) => ({
      code: f.code,
      severity: f.severity,
      flag: f.flag,
      ruleId: f.ruleId ?? null,
      headline: f.headline,
      lines: f.lines,
      detail: f.detail,
    })),
    counts,
    verdict,
    exitCode,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function renderRules() {
  const out = [`${TOOL} ${VERSION} · rules`, ''];
  for (const r of RULES) out.push(`${r.code}  ${r.severity.padEnd(SEV_WIDTH)} ${r.title}`);
  out.push('', `${RULES.length} 条规则`);
  return `${out.join('\n')}\n`;
}

export function renderExplain(code) {
  const r = ruleOf(code);
  if (!r) return null;
  const out = [`${r.code} · ${r.severity} · ${r.title}`, '', '为什么', `  ${r.why}`, '', '怎么修', `  ${r.fix}`];
  return `${out.join('\n')}\n`;
}

export function renderResolve({ source, flagName, ctxLabel, hit }) {
  const out = [`${TOOL} ${VERSION} · resolve`, `配置 ${source}`, `flag ${flagName} · 上下文 ${ctxLabel}`, ''];
  if (hit.kind === 'default') {
    out.push('命中 默认（没有规则匹配）', `变体 ${hit.variant === null ? '（未定义）' : hit.variant}`);
    return `${out.join('\n')}\n`;
  }
  const r = hit.rule;
  out.push(`命中 规则 ${r.id}（第 ${r.index + 1} 条）`);
  if (r.kind === 'variant') {
    out.push(`变体 ${r.variant}`);
    return `${out.join('\n')}\n`;
  }
  const segs = hit.segments;
  if (hit.slot === null) {
    out.push(`变体 取决于桶位（斜坡 ${segs.map((s) => `${s.variant} ${s.from}..${s.to - 1}`).join(' / ')}）`);
    return `${out.join('\n')}\n`;
  }
  out.push(`桶位 ${hit.slot}/${hit.buckets}`);
  out.push(hit.segment ? `变体 ${hit.segment.variant}（段 ${hit.segment.from}..${hit.segment.to - 1}）` : '变体 （该槽位没有归属）');
  return `${out.join('\n')}\n`;
}

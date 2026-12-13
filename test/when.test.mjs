// 匹配语义只有两条，这里把它们钉死。
// 特别是「取值列表不匹配 <other>」——这一条是「死规则」结论成立的前提：
// 一条只列了具体取值的规则，对未声明取值是不匹配的，而漏声明取值正是最常见的症状。
import test from 'node:test';
import assert from 'node:assert/strict';
import { OTHER, buildDomain } from '../src/universe.mjs';
import { conditionsOf, matchWhen, diagnoseWhen, isUnsatisfiable, WhenError } from '../src/when.mjs';

test('conditionsOf：属性名排序，取值排序，通配保持 "*"', () => {
  assert.deepEqual(conditionsOf({ plan: ['pro', 'free'], country: '*' }), [
    { attr: 'country', values: '*' },
    { attr: 'plan', values: ['free', 'pro'] },
  ]);
  assert.deepEqual(conditionsOf(undefined), []);
  assert.deepEqual(conditionsOf(null), []);
  assert.deepEqual(conditionsOf({}), []);
});

test('匹配语义：通配连 <other> 也匹配，取值列表不匹配 <other>', () => {
  const d = buildDomain({ plan: ['free'] });
  assert.equal(matchWhen({ plan: '*' }, { plan: OTHER }), true);
  assert.equal(
    matchWhen({ plan: ['free'] }, { plan: OTHER }),
    false,
    '<other> 只能被 "*" 命中——否则「死规则」永远报不出来',
  );
  assert.equal(matchWhen({ plan: ['free'] }, { plan: 'free' }), true);
  assert.equal(matchWhen({}, { plan: OTHER }), true, '空 when 不设限');
});

test('diagnoseWhen 三个信号互相独立，互不吞并', () => {
  const d = buildDomain({ country: ['CN'] });
  assert.deepEqual(diagnoseWhen({ country: ['FR'] }, d).undeclaredValues, [{ attr: 'country', value: 'FR' }]);
  assert.deepEqual(diagnoseWhen({ region: ['CN'] }, d).undeclaredAttrs, ['region']);
  assert.deepEqual(diagnoseWhen({ country: [] }, d).emptyValues, ['country']);
  assert.deepEqual(diagnoseWhen({ country: ['CN'] }, d), {
    undeclaredAttrs: [],
    undeclaredValues: [],
    emptyValues: [],
  });
});

test('when 的非法写法逐个报 WhenError', () => {
  assert.throws(() => conditionsOf('CN'), WhenError);
  assert.throws(() => conditionsOf({ country: 'CN' }), WhenError);
  assert.throws(() => conditionsOf({ country: ['*'] }), WhenError, '通配必须写成字符串 "*"，不能混进数组');
  assert.throws(() => conditionsOf({ country: [OTHER] }), WhenError);
  assert.throws(() => conditionsOf({ country: [''] }), WhenError);
  assert.throws(() => conditionsOf({ country: [1] }), WhenError);
});

test('isUnsatisfiable 只做必要条件判断，不枚举', () => {
  const d = buildDomain({ country: ['CN'] });
  assert.equal(isUnsatisfiable({ country: ['FR'] }, d), true);
  assert.equal(isUnsatisfiable({ region: ['CN'] }, d), true);
  assert.equal(isUnsatisfiable({ country: [] }, d), true);
  assert.equal(isUnsatisfiable({ country: ['CN'] }, d), false);
  assert.equal(isUnsatisfiable({}, d), false);
});

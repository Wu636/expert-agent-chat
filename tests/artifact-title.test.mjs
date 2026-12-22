import test from 'node:test';
import assert from 'node:assert/strict';
import { findArtifacts } from '../assets/js/artifacts.js';

const URL_ = 'https://apps.polymas.com/site/s/g6vk1eC8/index.html';

test('链接文字只是文件名时，改用回复中写明的标题', () => {
  const text = `演示网页已完成。\n\n**标题**：《校园暴雨：应急预案管理决策推演》\n\n**演示链接**：[index.html](${URL_})`;
  assert.deepEqual(findArtifacts(text), [{ url: URL_, title: '校园暴雨：应急预案管理决策推演' }]);
});

test('只有文件名且没有标题行时，退回通用名称', () => {
  assert.equal(findArtifacts(`[plan-storm.html](${URL_})`)[0].title, '互动网页 g6vk1eC8');
});

test('有意义的链接文字保持不变', () => {
  assert.equal(findArtifacts(`标题：甲\n[防汛演练互动页](${URL_})`)[0].title, '防汛演练互动页');
});

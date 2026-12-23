import test from 'node:test';
import assert from 'node:assert/strict';
import { findArtifacts } from '../assets/js/artifacts.js';
import { wordFile } from '../assets/js/docx-preview.js';

const URL_A = 'https://apps.polymas.com/site/s/Ab12Cd/index.html';
const urls = (text) => findArtifacts(text).map((a) => a.url);

test('识别裸链接、Markdown 链接与紧贴中文标点的链接，并去重', () => {
  assert.deepEqual(urls(`链接${URL_A}可直接打开。\n[防汛演练](${URL_A}) ${URL_A}.`), [URL_A]);
  assert.equal(findArtifacts(`[防汛演练](${URL_A})`)[0].title, '防汛演练');
  assert.equal(findArtifacts(URL_A)[0].title, '互动网页 Ab12Cd');
});

test('只接受 https、主机名与路径完全匹配的链接', () => {
  for (const bad of [
    'http://apps.polymas.com/site/s/a/index.html',
    'https://apps.polymas.com.evil.com/site/s/a/index.html',
    'https://evil-apps.polymas.com/site/s/a/index.html',
    'https://apps.polymas.com:444/site/s/a/index.html',
    'https://user@apps.polymas.com/site/s/a/index.html',
    'https://apps.polymas.com/site/s/a-b/index.html',
    'https://apps.polymas.com/site/s/a/x/index.html',
    'https://apps.polymas.com/site/s/a/index.htmlx',
    'https://apps.polymas.com/site/s/a/index.html.js',
    'https://apps.polymas.com/site/s/../index.html',
  ]) assert.deepEqual(urls(bad), [], bad);
});

test('Word 文件卡保留签名参数，支持中文文件名和无扩展名的下载地址', () => {
  const url = 'https://files.example.com/a/%E9%9C%80%E6%B1%82.DOCX?key=a%2Bb&v=2';
  assert.deepEqual(wordFile(url), { url, title: '需求.DOCX' });
  assert.equal(wordFile(url, '需求稿').title, '需求稿');
  assert.equal(wordFile('https://files.example.com/download?id=3', '方案.docx').title, '方案.docx');
  for (const bad of ['http://a/b.docx', 'https://user@a/b.docx', 'javascript:alert(1)', 'data:,a.docx']) {
    assert.equal(wordFile(bad, '方案.docx'), null);
  }
  assert.equal(wordFile('https://a/b.docx.exe'), null);
  assert.equal(wordFile('https://a/b.pdf'), null);
});

/*
 * Проверка реестра таблиц.
 *
 * Для каждой таблицы из assets/data.json определяет статус:
 *   ok      — таблица открывается по ссылке (анонимная проверка);
 *   closed  — доступ закрыт (Google просит войти в аккаунт);
 *   deleted — таблица удалена (HTTP 404).
 *
 * Для доступных таблиц обновляет название из заголовка страницы.
 * Результат: перезаписывает assets/data.json и пересобирает assets/data.js.
 * Запуск: node tools/check-registry.js
 */
const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT = path.join(__dirname, '..');
const DATA_JSON = path.join(ROOT, 'assets', 'data.json');
const DATA_JS = path.join(ROOT, 'assets', 'data.js');

const CONCURRENCY = 5;
const TIMEOUT_MS = 15000;
const RETRIES = 2;

function fetch(url) {
  return new Promise(function (resolve, reject) {
    const req = https.get(url, { timeout: TIMEOUT_MS }, function (res) {
      let body = '';
      res.on('data', function (c) { body += c; });
      res.on('end', function () { resolve({ status: res.statusCode, body: body }); });
    });
    req.on('timeout', function () { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

async function fetchRetry(url) {
  let lastErr = null;
  for (let i = 0; i <= RETRIES; i++) {
    try { return await fetch(url); } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

/** Статус таблицы + актуальное название. */
async function checkItem(item) {
  const id = item.id || String(item.url || '').match(/\/d\/([a-zA-Z0-9-_]+)/)[1];
  try {
    const gviz = await fetchRetry('https://docs.google.com/spreadsheets/d/' + id + '/gviz/tq?tqx=out:json');
    if (gviz.status === 404) return { status: 'deleted' };
    const ok = gviz.body.indexOf('"status":"ok"') >= 0 ||
      gviz.body.indexOf('setResponse({"version"') >= 0;
    if (!ok) return { status: 'closed' };

    // доступна: обновим название из <title> страницы
    let title = null;
    try {
      const page = await fetchRetry('https://docs.google.com/spreadsheets/d/' + id + '/edit');
      const m = page.body.match(/<title>([^<]+)<\/title>/);
      if (m) title = m[1].replace(/\s*-\s*Google (Таблицы|Sheets)\s*$/i, '').trim();
    } catch (e) { /* название не критично */ }
    return { status: 'ok', title: title };
  } catch (e) {
    return { status: 'closed', error: String(e && e.message || e) }; // сеть/таймаут — считаем закрытой, но не удаляем
  }
}

async function main() {
  const data = JSON.parse(fs.readFileSync(DATA_JSON, 'utf8'));
  console.log('Проверяем', data.length, 'таблиц…');

  let idx = 0;
  const stats = { ok: 0, closed: 0, deleted: 0 };
  const renamed = [];

  async function worker() {
    while (idx < data.length) {
      const i = idx++;
      const item = data[i];
      const r = await checkItem(item);
      item.status = r.status;
      item.checkedAt = new Date().toISOString();
      stats[r.status]++;
      if (r.status === 'ok' && r.title && r.title !== item.title) {
        renamed.push(item.title + ' → ' + r.title);
        item.title = r.title;
      }
      process.stdout.write('\r' + (i + 1) + '/' + data.length + ' (ok ' + stats.ok + ', закрыто ' + stats.closed + ', удалено ' + stats.deleted + ')   ');
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log('');

  // Пишем файлы только при реальном изменении (статус/название) или если
  // последняя проверка старше 6 часов — иначе cron делал бы пустые коммиты.
  const prev = JSON.parse(fs.readFileSync(DATA_JSON, 'utf8'));
  const prevMap = {};
  prev.forEach(function (d) { prevMap[d.id] = d; });
  let changed = prev.length !== data.length;
  if (!changed) {
    for (const d of data) {
      const p = prevMap[d.id];
      if (!p || p.status !== d.status || p.title !== d.title) { changed = true; break; }
    }
  }
  let stale = true;
  try {
    stale = (Date.now() - new Date(summaryCheckedAt(prev)).getTime()) > 6 * 3600 * 1000;
  } catch (e) {}

  const summary = {
    checkedAt: new Date().toISOString(),
    total: data.length,
    ok: stats.ok,
    closed: stats.closed,
    deleted: stats.deleted,
    renamed: renamed,
    written: changed || stale
  };

  if (changed || stale) {
    fs.writeFileSync(DATA_JSON, JSON.stringify(data, null, 1));
    fs.writeFileSync(DATA_JS,
      '// Реестр таблиц: данные (обновляется автоматически, см. .github/workflows/refresh.yml)\n' +
      'window.NR_SNAPSHOT = ' + JSON.stringify(data) + ';\n');
  }

  console.log(JSON.stringify(summary, null, 1));

  function summaryCheckedAt(items) {
    let max = '';
    items.forEach(function (d) { if (d.checkedAt && String(d.checkedAt) > max) max = String(d.checkedAt); });
    return max || '2000-01-01';
  }
}

main().catch(function (e) { console.error(e); process.exit(1); });

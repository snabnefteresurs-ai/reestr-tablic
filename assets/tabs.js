/*
 * Боковые вкладки разделов сайта.
 *
 * Чтобы добавить вкладку — допишите объект в массив TABS:
 *   { id: 'signatures', label: 'Подписи для почт', url: 'https://…' }
 * Страница по url встроится во вкладку через iframe (загружается при первом
 * открытии вкладки). Первая вкладка (registry) — сам реестр таблиц.
 */
(function () {
  'use strict';

  var TABS = [
    { id: 'registry', label: 'Реестр таблиц' },
    { id: 'signatures', label: 'Подписи для почт', url: 'https://iqcxlyhmpifei.kimi.page/' }
  ];

  var LS_TAB = 'nr-active-tab';

  var nav = document.getElementById('side-tabs');
  if (!nav) return;
  var app = document.querySelector('.app');
  var pages = {};

  TABS.forEach(function (t) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'side-tab';
    btn.setAttribute('data-tab', t.id);
    btn.textContent = t.label;
    nav.appendChild(btn);

    if (t.id !== 'registry') {
      var sec = document.createElement('section');
      sec.className = 'tab-page';
      sec.id = 'tab-' + t.id;
      sec.hidden = true;
      document.body.appendChild(sec);
      pages[t.id] = { sec: sec, url: t.url, loaded: false };
    }
  });

  function activate(id, save) {
    TABS.forEach(function (t) {
      var on = t.id === id;
      nav.querySelector('[data-tab="' + t.id + '"]').classList.toggle('active', on);
      if (t.id === 'registry') {
        if (app) app.hidden = !on;
      } else {
        var p = pages[t.id];
        p.sec.hidden = !on;
        if (on && !p.loaded && p.url) {
          var f = document.createElement('iframe');
          f.className = 'tab-frame';
          f.src = p.url;
          p.sec.appendChild(f);
          p.loaded = true;
        }
      }
    });
    if (save !== false) {
      try { localStorage.setItem(LS_TAB, id); } catch (e) {}
    }
  }

  nav.addEventListener('click', function (e) {
    var b = e.target.closest('[data-tab]');
    if (!b) return;
    activate(b.getAttribute('data-tab'));
  });

  // при загрузке — открыть вкладку, выбранную в прошлый раз
  var saved = 'registry';
  try { saved = localStorage.getItem(LS_TAB) || 'registry'; } catch (e) {}
  if (saved !== 'registry' && !pages[saved]) saved = 'registry';
  activate(saved, false);
})();

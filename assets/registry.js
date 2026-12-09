/*
 * Реестр таблиц Нефтересурс — приложение.
 *
 * Что умеет:
 *  - показывает реестр Google-таблиц (встроенный снимок + живое обновление);
 *  - кнопка «Обновить реестр» запрашивает свежие данные из Google Apps Script
 *    (URL хранится в localStorage), показывает статус и перерисовывает список;
 *  - поиск, категории, «Только наши»;
 *  - «Мои фильтры»: пользовательские правила (слова, исключения, категория,
 *    владелец, доступ, дата) в localStorage — применяются автоматически
 *    к любым новым таблицам после обновления реестра;
 *  - автоматический фильтр «Новые»: таблицы, добавленные с прошлого визита.
 */
(function () {
  'use strict';

  /* ==================== хранилище ==================== */

  var LS = {
    filters: 'nr-custom-filters',
    active: 'nr-active-filter',
    seen: 'nr-seen-tables',
    seenFresh: 'nr-seen-seeded',
    endpoint: 'nr-endpoint',
    live: 'nr-live-data'
  };

  function loadJSON(key, fallback) {
    try {
      var v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) { return fallback; }
  }

  function saveJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  /* ==================== данные ==================== */

  var CATEGORIES = ['Поставщики и реестры', 'Фитаут', 'Объекты и тендеры', 'Протоколы и КП',
    'Склад и снабжение', 'Финансы', 'HR и офис', 'Прочее'];

  var snapshot = (window.NR_SNAPSHOT || []).slice();
  var liveCache = loadJSON(LS.live, null);
  var data = (liveCache && Array.isArray(liveCache.items) && liveCache.items.length)
    ? liveCache.items
    : snapshot;

  /* ==================== состояние интерфейса ==================== */

  var state = {
    query: '',
    category: 'Все',
    onlyMine: false
  };

  var customFilters = loadJSON(LS.filters, []);
  var activeFilterId = loadJSON(LS.active, null);
  var seen = loadJSON(LS.seen, {});
  var editingId = null;

  /* ==================== элементы ==================== */

  function $(id) { return document.getElementById(id); }

  var el = {
    search: $('search'),
    onlyMine: $('only-mine'),
    foundCount: $('found-count'),
    catChips: $('cat-chips'),
    newChip: $('new-chip'),
    myChips: $('my-chips'),
    addFilter: $('add-filter'),
    myStats: $('my-stats'),
    editor: $('editor'),
    list: $('list'),
    btnUpdate: $('btn-update'),
    btnUpdateText: $('btn-update-text'),
    updateStatus: $('update-status'),
    dataSource: $('data-source'),
    setupModal: $('setup-modal'),
    endpointUrl: $('endpoint-url')
  };

  /* ==================== утилиты ==================== */

  var MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля',
    'августа', 'сентября', 'октября', 'ноября', 'декабря'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function relTime(ts) {
    var days = Math.floor((Date.now() - new Date(ts).getTime()) / 86400000);
    if (days <= 0) return 'сегодня';
    if (days === 1) return 'вчера';
    if (days < 7) return days + ' дн. назад';
    if (days < 31) return Math.floor(days / 7) + ' нед. назад';
    if (days < 365) return Math.floor(days / 30.4) + ' мес. назад';
    return Math.floor(days / 365) + ' г. назад';
  }

  function monthLabel(monthKey) { // "2026-12" -> "12 декабря 2026"
    var parts = monthKey.split('-');
    return parseInt(parts[1], 10) + ' ' + MONTHS_GEN[parseInt(parts[1], 10) - 1] + ' ' + parts[0];
  }

  function fmtDate(ts) {
    try { return new Date(ts).toLocaleDateString('ru-RU'); } catch (e) { return ''; }
  }

  function norm(s) { return (s || '').toLowerCase().replace(/ё/g, 'е'); }

  function normWords(str) {
    return norm(str).split(',').map(function (w) { return w.trim(); }).filter(Boolean);
  }

  /* ==================== мои фильтры: логика ==================== */

  function matchFilter(d, f) {
    var hay = norm(d.title + ' ' + d.owner + ' ' + (d.editedBy || ''));

    var kw = normWords(f.kw);
    if (kw.length && !kw.some(function (w) { return hay.indexOf(w) >= 0; })) return false;

    var ex = normWords(f.exclude);
    if (ex.some(function (w) { return hay.indexOf(w) >= 0; })) return false;

    if (f.category && f.category !== 'Любая' && d.category !== f.category) return false;

    if (f.owner && norm(d.owner).indexOf(norm(f.owner)) < 0) return false;

    if (f.access === 'edit' && !d.canEdit) return false;
    if (f.access === 'view' && d.canEdit) return false;

    if (f.newerThan) {
      if (!d.modifiedTs || new Date(d.modifiedTs).getTime() < Date.now() - Number(f.newerThan) * 86400000) return false;
    }
    if (f.dateFrom) {
      if (!d.modifiedTs || new Date(d.modifiedTs).getTime() < new Date(f.dateFrom + 'T00:00:00').getTime()) return false;
    }
    if (f.dateTo) {
      if (!d.modifiedTs || new Date(d.modifiedTs).getTime() > new Date(f.dateTo + 'T23:59:59').getTime()) return false;
    }
    return true;
  }

  function getActiveCustom() {
    if (!activeFilterId) return null;
    for (var i = 0; i < customFilters.length; i++) {
      if (customFilters[i].id === activeFilterId) return customFilters[i];
    }
    return null;
  }

  function isNewMode() { return activeFilterId === '__new__'; }

  function describeFilter(f) {
    var parts = [];
    if (f.kw) parts.push('содержит: ' + f.kw);
    if (f.exclude) parts.push('исключая: ' + f.exclude);
    if (f.category && f.category !== 'Любая') parts.push('категория: ' + f.category);
    if (f.owner) parts.push('владелец: ' + f.owner);
    if (f.access === 'edit') parts.push('доступ: редактирование');
    if (f.access === 'view') parts.push('доступ: просмотр');
    if (f.newerThan) parts.push('изменены за последние ' + f.newerThan + ' дн.');
    if (f.dateFrom || f.dateTo) parts.push('период: ' + (f.dateFrom || '…') + ' — ' + (f.dateTo || '…'));
    return parts.join('; ') || 'показывает всё';
  }

  /* ==================== конвейер отбора ==================== */

  function visibleData() {
    var q = norm(state.query.trim());
    var f = getActiveCustom();
    var onlyNew = isNewMode();

    return data.filter(function (d) {
      if (state.category !== 'Все' && d.category !== state.category) return false;
      if (state.onlyMine && !d.mine) return false;
      if (q) {
        var hay = norm(d.title + ' ' + d.owner + ' ' + (d.editedBy || ''));
        if (hay.indexOf(q) < 0) return false;
      }
      if (onlyNew && seen[d.id]) return false;
      if (f && !matchFilter(d, f)) return false;
      return true;
    }).sort(function (a, b) {
      var ia = CATEGORIES.indexOf(a.category), ib = CATEGORIES.indexOf(b.category);
      if (ia !== ib) return ia - ib;
      return String(b.modifiedTs).localeCompare(String(a.modifiedTs));
    });
  }

  /* ==================== рендеринг ==================== */

  function renderCatChips() {
    var counts = {};
    data.forEach(function (d) { counts[d.category] = (counts[d.category] || 0) + 1; });

    var html = '<button class="chip' + (state.category === 'Все' ? ' active' : '') + '" data-cat="Все">Все</button>';
    CATEGORIES.forEach(function (c) {
      if (!counts[c]) return;
      html += '<button class="chip' + (state.category === c ? ' active' : '') + '" data-cat="' + esc(c) + '">' +
        esc(c) + '<span class="n">' + counts[c] + '</span></button>';
    });
    el.catChips.innerHTML = html;
  }

  function renderMyChips(newCount) {
    var html = '';
    customFilters.forEach(function (f) {
      html += '<button class="chip' + (activeFilterId === f.id ? ' active' : '') + '" data-filter="' + f.id + '"' +
        ' title="' + esc(describeFilter(f)) + '">' + esc(f.name) +
        '<span class="edit" data-edit="' + f.id + '" title="Изменить">✎</span>' +
        '<span class="del" data-del="' + f.id + '" title="Удалить">×</span></button>';
    });
    el.myChips.innerHTML = html;

    el.newChip.innerHTML = '<button class="chip chip-new' + (isNewMode() ? ' active' : '') + '"' +
      ' data-new="1" title="Таблицы, добавленные с вашего прошлого визита">Новые<span class="n">' + newCount + '</span></button>';
    el.newChip.style.display = (newCount > 0 || isNewMode()) ? '' : 'none';
  }

  function renderList() {
    var items = visibleData();
    var totalNew = data.filter(function (d) { return !seen[d.id]; }).length;

    el.foundCount.textContent = items.length;
    renderCatChips();
    renderMyChips(totalNew);

    if (activeFilterId) {
      el.myStats.textContent = 'показано: ' + items.length + ' из ' + data.length;
    } else {
      el.myStats.textContent = '';
    }

    if (!items.length) {
      el.list.innerHTML = '<div class="empty">Ничего не найдено. Измените запрос или сбросьте фильтры.</div>';
      return;
    }

    // группировка по месяцам
    var groups = new Map();
    items.forEach(function (d) {
      var key = (d.modified || '').slice(0, 7) || '0000-00';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(d);
    });
    var keys = Array.from(groups.keys()).sort().reverse();

    var html = '';
    keys.forEach(function (key) {
      var arr = groups.get(key);
      html += '<section class="month">' +
        '<div class="month-head"><span class="month-dot">●</span>' +
        '<h2 class="month-title">' + esc(monthLabel(key)) + '</h2>' +
        '<div class="month-line"></div>' +
        '<span class="month-count">' + arr.length + '</span></div>' +
        '<ul class="table-list">';

      arr.forEach(function (d) {
        var isNew = !seen[d.id];
        var ownerLine = esc(d.owner) + (d.editedBy && d.editedBy !== d.owner ? ' · изменил(а): ' + esc(d.editedBy) : '');
        html += '<li class="table-card"><a href="' + esc(d.url) + '" target="_blank" rel="noreferrer">' +
          '<div class="tc-main">' +
          '<div class="tc-title">' + esc(d.title) + (isNew ? '<span class="badge-new">NEW</span>' : '') + '</div>' +
          '<div class="tc-owner">' + ownerLine + '</div>' +
          '</div>' +
          '<div class="tc-cat"><span class="pill">' + esc(d.category) + '</span></div>' +
          '<div class="tc-date">' + esc(fmtDate(d.modifiedTs)) + '<div class="tc-rel">' + esc(relTime(d.modifiedTs)) + '</div></div>' +
          '<div class="tc-access">' + (d.canEdit
            ? '<span class="can-edit">редактирование</span>'
            : '<span class="ro">просмотр</span>') + '</div>' +
          '</a></li>';
      });

      html += '</ul></section>';
    });

    el.list.innerHTML = html;
  }

  /* ==================== редактор фильтра ==================== */

  function fillCategorySelect(selected) {
    var sel = $('f-category');
    sel.innerHTML = '<option>Любая</option>' +
      CATEGORIES.map(function (c) { return '<option' + (c === selected ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
  }

  function openEditor(filter) {
    editingId = filter ? filter.id : null;
    $('editor-title').textContent = editingId ? 'Изменить фильтр' : 'Новый фильтр';
    $('f-title').value = filter ? filter.name : '';
    $('f-kw').value = filter ? (filter.kw || '') : '';
    $('f-exclude').value = filter ? (filter.exclude || '') : '';
    $('f-owner').value = filter ? (filter.owner || '') : '';
    $('f-newer').value = filter ? (filter.newerThan || '') : '';
    $('f-datefrom').value = filter ? (filter.dateFrom || '') : '';
    $('f-dateto').value = filter ? (filter.dateTo || '') : '';
    $('f-access').value = filter ? (filter.access || '') : '';
    fillCategorySelect(filter ? filter.category : 'Любая');
    el.editor.hidden = false;
    $('f-title').focus();
  }

  function closeEditor() {
    editingId = null;
    el.editor.hidden = true;
  }

  function saveEditor() {
    var f = editingId ? null : { id: 'f' + Date.now().toString(36) };
    if (editingId) {
      for (var i = 0; i < customFilters.length; i++) {
        if (customFilters[i].id === editingId) f = customFilters[i];
      }
    }
    if (!f) { closeEditor(); return; }

    var name = $('f-title').value.trim();
    if (!name) {
      $('f-title').style.borderColor = '#D33';
      $('f-title').focus();
      return;
    }
    $('f-title').style.borderColor = '';

    f.name = name;
    f.kw = $('f-kw').value.trim();
    f.exclude = $('f-exclude').value.trim();
    f.category = $('f-category').value;
    f.owner = $('f-owner').value.trim();
    f.access = $('f-access').value;
    f.newerThan = $('f-newer').value;
    f.dateFrom = $('f-datefrom').value;
    f.dateTo = $('f-dateto').value;

    if (!editingId) customFilters.push(f);
    saveJSON(LS.filters, customFilters);
    closeEditor();
    setActive(f.id);
  }

  function setActive(id) {
    activeFilterId = id;
    saveJSON(LS.active, id);
    renderList();
  }

  function deleteFilter(id) {
    var f = null;
    customFilters = customFilters.filter(function (x) {
      if (x.id === id) { f = x; return false; }
      return true;
    });
    saveJSON(LS.filters, customFilters);
    if (activeFilterId === id) activeFilterId = null;
    saveJSON(LS.active, activeFilterId);
    if (f) renderList();
  }

  /* ==================== «Новые»: отметка просмотренным ==================== */

  function markSeen() {
    data.forEach(function (d) { seen[d.id] = 1; });
    saveJSON(LS.seen, seen);
    saveJSON(LS.seenFresh, true);
    if (isNewMode()) activeFilterId = null;
    saveJSON(LS.active, activeFilterId);
    renderList();
  }

  /* ==================== обновление реестра ==================== */

  function setStatus(text, isErr) {
    el.updateStatus.textContent = text || '';
    el.updateStatus.classList.toggle('err', !!isErr);
  }

  function latestModified(items) {
    var max = '';
    items.forEach(function (d) {
      if (String(d.modifiedTs) > max) max = String(d.modifiedTs);
    });
    return max;
  }

  function statusFromData() {
    var src = (liveCache && liveCache.items === data) ? liveCache : null;
    var stamp = src ? new Date(src.ts) : null;
    var when = stamp ? stamp.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    var newest = latestModified(data);
    var newestTxt = newest ? ' · свежайшая таблица: ' + fmtDate(newest) : '';
    el.dataSource.textContent = 'Данные: Google Диск' + (when ? ' · обновлено ' + when : '') + newestTxt;
  }

  function validatePayload(json) {
    if (!Array.isArray(json)) return null;
    var items = json.filter(function (d) { return d && d.url && d.title; });
    if (!items.length) return null;
    items.forEach(function (d) {
      if (!d.category) d.category = 'Прочее';
      if (!d.modified && d.modifiedTs) d.modified = String(d.modifiedTs).slice(0, 10);
      d.canEdit = !!d.canEdit;
      d.mine = !!d.mine;
    });
    return items;
  }

  function refreshRegistry() {
    var endpoint = '';
    try { endpoint = (localStorage.getItem(LS.endpoint) || '').trim(); } catch (e) {}

    if (!endpoint) {
      openSetup();
      return;
    }
    doRefresh(endpoint, true);
  }

  function doRefresh(endpoint, saveEndpoint) {
    if (saveEndpoint) {
      try { localStorage.setItem(LS.endpoint, endpoint); } catch (e) {}
    }
    el.btnUpdate.disabled = true;
    el.btnUpdateText.textContent = 'Обновление…';
    setStatus('Запрашиваем данные с Google Диска…', false);

    if (typeof fetch !== 'function') {
      el.btnUpdate.disabled = false;
      el.btnUpdateText.textContent = 'Обновить реестр';
      setStatus('Браузер не поддерживает обращение к веб-приложению (нет fetch). Обновите браузер.', true);
      return;
    }

    fetch(endpoint, { redirect: 'follow' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (json) {
        var items = validatePayload(json);
        if (!items) throw new Error('Непонятный ответ: ожидался массив таблиц');

        data = items;
        liveCache = { ts: Date.now(), items: items };
        saveJSON(LS.live, liveCache);

        renderList();
        statusFromData();
        setStatus('Обновлено: ' + items.length + ' таблиц. Новые фильтры и пометки применены автоматически.', false);
      })
      .catch(function (err) {
        setStatus('Не удалось обновить: ' + (err && err.message ? err.message : err) +
          '. Проверьте URL веб-приложения и доступ «Все» при развёртывании.', true);
      })
      .finally(function () {
        el.btnUpdate.disabled = false;
        el.btnUpdateText.textContent = 'Обновить реестр';
      });
  }

  /* ==================== модальное окно настройки ==================== */

  function openSetup() {
    var endpoint = '';
    try { endpoint = localStorage.getItem(LS.endpoint) || ''; } catch (e) {}
    el.endpointUrl.value = endpoint;
    el.setupModal.hidden = false;
  }

  function closeSetup() {
    el.setupModal.hidden = true;
  }

  /* ==================== события ==================== */

  el.search.addEventListener('input', function () {
    state.query = el.search.value;
    renderList();
  });

  el.onlyMine.addEventListener('change', function () {
    state.onlyMine = el.onlyMine.checked;
    renderList();
  });

  el.catChips.addEventListener('click', function (e) {
    var b = e.target.closest('[data-cat]');
    if (!b) return;
    state.category = b.getAttribute('data-cat');
    renderList();
  });

  el.myChips.addEventListener('click', function (e) {
    var del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      var id = del.getAttribute('data-del');
      var f = customFilters.filter(function (x) { return x.id === id; })[0];
      if (f && window.confirm('Удалить фильтр «' + f.name + '»?')) deleteFilter(id);
      return;
    }
    var edit = e.target.closest('[data-edit]');
    if (edit) {
      e.stopPropagation();
      var ef = customFilters.filter(function (x) { return x.id === edit.getAttribute('data-edit'); })[0];
      if (ef) openEditor(ef);
      return;
    }
    var b = e.target.closest('[data-filter]');
    if (b) {
      var fid = b.getAttribute('data-filter');
      setActive(activeFilterId === fid ? null : fid);
    }
  });

  el.newChip.addEventListener('click', function (e) {
    if (!e.target.closest('[data-new]')) return;
    if (isNewMode()) {
      setActive(null);
      markSeen();
    } else {
      setActive('__new__');
    }
  });

  el.addFilter.addEventListener('click', function () { openEditor(null); });
  $('save-filter').addEventListener('click', saveEditor);
  $('cancel-filter').addEventListener('click', closeEditor);

  el.btnUpdate.addEventListener('click', refreshRegistry);
  $('setup-close').addEventListener('click', closeSetup);
  el.setupModal.addEventListener('click', function (e) {
    if (e.target === el.setupModal) closeSetup();
  });

  $('save-endpoint').addEventListener('click', function () {
    var url = el.endpointUrl.value.trim();
    if (!url) {
      el.endpointUrl.style.borderColor = '#D33';
      return;
    }
    el.endpointUrl.style.borderColor = '';
    closeSetup();
    doRefresh(url, true);
  });

  $('setup-refresh').addEventListener('click', function () {
    var url = el.endpointUrl.value.trim();
    if (!url) {
      el.endpointUrl.style.borderColor = '#D33';
      return;
    }
    el.endpointUrl.style.borderColor = '';
    doRefresh(url, false);
  });

  $('copy-agent-cmd').addEventListener('click', function () {
    var done = function () { setStatus('Команда «обнови реестр» скопирована — отправьте её агенту в чате Kimi Work.', false); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText('обнови реестр').then(done, done);
    } else {
      var t = document.createElement('textarea');
      t.value = 'обнови реестр';
      document.body.appendChild(t);
      t.select();
      try { document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(t);
      done();
    }
  });

  window.addEventListener('pagehide', function () {
    if (!loadJSON(LS.seenFresh, false)) return;
    // посев при первом визите: считаем текущий список просмотренным
    if (!Object.keys(seen).length) {
      data.forEach(function (d) { seen[d.id] = 1; });
      saveJSON(LS.seen, seen);
    }
  });

  /* ==================== запуск ==================== */

  function boot() {
    // первый визит: посеять seen текущим списком, чтобы «Новые» показывало
    // только реально добавленные позже таблицы
    if (!loadJSON(LS.seenFresh, false)) {
      saveJSON(LS.seenFresh, true);
      if (!Object.keys(seen).length) {
        data.forEach(function (d) { seen[d.id] = 1; });
        saveJSON(LS.seen, seen);
      }
    }

    renderList();
    statusFromData();

    // если подключено автообновление и кэш устарел (> 24 ч) — обновимся молча
    var endpoint = '';
    try { endpoint = (localStorage.getItem(LS.endpoint) || '').trim(); } catch (e) {}
    if (endpoint && liveCache && Date.now() - liveCache.ts > 24 * 3600 * 1000) {
      doRefresh(endpoint, false);
    } else if (endpoint && !liveCache && data === snapshot) {
      doRefresh(endpoint, false);
    }
  }

  boot();
})();

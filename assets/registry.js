/*
 * Реестр таблиц Нефтересурс — приложение.
 *
 * Как обновляются данные (единственный источник — ваш Google Диск):
 *  - кнопка «Обновить реестр» обращается к веб-приложению Google Apps Script
 *    (URL …/exec, задаётся ссылкой «Подключить Google Диск») и получает список
 *    таблиц, видимых аккаунту Снаба;
 *  - таблицы, к которым закрыли доступ или которые удалили, пропадают из
 *    выдачи Диска и автоматически скрываются из реестра (видны в «Удалённых»).
 *
 * Фильтры:
 *  - «Все отделы / ОМТС / СДО / …» — вкладки отделов по владельцу таблицы
 *    (выбор запоминается в браузере отдела);
 *  - «Новые» — таблицы, добавленные с прошлого визита (автоматически);
 *  - «Проблемные» — удалённые и закрытые таблицы (обычно скрыты);
 *  - «Мои фильтры» — правила пользователя (слово, исключения, категория,
 *    владелец, доступ, дата), хранятся в localStorage и применяются
 *    к любым новым таблицам автоматически.
 */
(function () {
  'use strict';

  /* ==================== хранилище ==================== */

  var LS = {
    filters: 'nr-custom-filters',
    active: 'nr-active-filter',
    seen: 'nr-seen-tables',
    seenFresh: 'nr-seen-seeded',
    live: 'nr-live-data',
    endpoint: 'nr-endpoint',
    dept: 'nr-active-dept',
    customCats: 'nr-categories',
    catOverrides: 'nr-cat-overrides',
    customDepts: 'nr-departments',
    deptOverrides: 'nr-dept-overrides',
    hidden: 'nr-hidden-tables'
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

  // Фильтры по назначению таблиц (как было на сайте изначально).
  // Названия папок с Диска раскладываются по этим назначениям (см. mapCategory).
  var CATEGORIES = ['Поставщики и реестры', 'Фитаут', 'Объекты и тендеры', 'Протоколы и КП',
    'Склад и снабжение', 'Финансы', 'HR и офис', 'Прочее'];

  // категории, добавленные пользователем (через «+ Категория»)
  var customCats = loadJSON(LS.customCats, []);
  // ручные назначения категорий таблицам: ключ таблицы -> категория (переживают обновления)
  var catOverrides = loadJSON(LS.catOverrides, {});
  // отделы, добавленные пользователем (через «+ Отдел»)
  var customDepts = loadJSON(LS.customDepts, []);
  // ручные назначения отделов таблицам: ключ таблицы -> отдел
  var deptOverrides = loadJSON(LS.deptOverrides, {});
  // таблицы, скрытые из реестра вручную (локальный кэш серверного списка)
  var hiddenMap = loadJSON(LS.hidden, {});

  var snapshot = (window.NR_SNAPSHOT || []).slice();
  var liveCache = loadJSON(LS.live, null);
  var data = (liveCache && Array.isArray(liveCache.items) && liveCache.items.length)
    ? liveCache.items
    : snapshot;

  // закэшированные/встроенные данные раскладываем по назначениям —
  // сначала ручные назначения пользователя, потом автоматика по имени папки
  data.forEach(function (d) {
    d.category = catOverrides[keyOf(d)] || mapCategory(d.category);
  });

  function categoriesOf(items) {
    var counts = {};
    items.forEach(function (d) {
      if (isOk(d) && !isHidden(d)) counts[d.category] = (counts[d.category] || 0) + 1;
    });
    return counts;
  }

  /* Название папки с Диска -> назначение таблицы. */
  function mapCategory(name) {
    var s = norm(name);
    if (!s) return 'Прочее';
    if (s.indexOf('фитаут') >= 0) return 'Фитаут';
    if (s.indexOf('постав') >= 0 || s.indexOf('реестр') >= 0) return 'Поставщики и реестры';
    if (s.indexOf('протокол') >= 0 || s.indexOf('кп') >= 0) return 'Протоколы и КП';
    if (s.indexOf('склад') >= 0 || s.indexOf('снабж') >= 0) return 'Склад и снабжение';
    if (s.indexOf('финанс') >= 0 || s.indexOf('затрат') >= 0 || s.indexOf('деньг') >= 0) return 'Финансы';
    if (s.indexOf('hr') >= 0 || s.indexOf('кадр') >= 0 || s.indexOf('табель') >= 0 || s.indexOf('офис') >= 0) return 'HR и офис';
    if (s.indexOf('тендер') >= 0 || s.indexOf('объект') >= 0) return 'Объекты и тендеры';
    return 'Прочее';
  }

  /* ==================== свои категории ==================== */

  /* Полный список категорий: базовые + добавленные пользователем. */
  function allCategories() {
    return CATEGORIES.concat(customCats);
  }

  /* Добавить категорию в список. name не задан — спросит через prompt. */
  function addCategory(name) {
    if (name == null) {
      name = window.prompt('Новая категория (назначение) таблиц:\nнапример: Монтаж, Логистика, ИТ');
    }
    if (name === null) return false;
    name = String(name).trim();
    if (!name) return false;
    if (allCategories().some(function (c) { return norm(c) === norm(name); })) return false;
    customCats.push(name);
    saveJSON(LS.customCats, customCats);
    return true;
  }

  /* Удалить пользовательскую категорию (только если в ней нет таблиц). */
  function removeCustomCategory(name) {
    if (categoriesOf(data)[name]) {
      window.alert('В категории «' + name + '» есть таблицы — сначала переназначьте их.');
      return;
    }
    customCats = customCats.filter(function (c) { return c !== name; });
    saveJSON(LS.customCats, customCats);
    if (state.category === name) state.category = 'Все';
    renderList();
  }

  /* Ручное назначение категории таблице.
     Новое название создаёт категорию автоматически; назначение сохраняется
     в браузере и переживает обновления реестра с Диска. */
  function setTableCategory(key, name) {
    if (name === null) return;
    name = String(name).trim();
    if (!name) return;
    var canonical = allCategories().filter(function (c) { return norm(c) === norm(name); })[0];
    if (!canonical) {
      customCats.push(name);
      saveJSON(LS.customCats, customCats);
      canonical = name;
    }
    catOverrides[key] = canonical;
    saveJSON(LS.catOverrides, catOverrides);
    data.forEach(function (d) { if (keyOf(d) === key) d.category = canonical; });
    renderList();
  }

  /* ==================== вкладки отделов ==================== */

  var DEPARTMENTS = ['ОМТС', 'СДО', 'Спецтехника', 'ОПП', 'ПТО', 'ОТСС'];

  /* Точное соответствие: аккаунт владельца (нижний регистр) -> отдел.
     Дополняйте по мере необходимости — например 'rom345123': 'ОМТС'.
     Ключевые слова из DEPT_KEYS ловят и аккаунты вида pto.nefteresurs,
     omts.nefteresurs и т.п. автоматически. */
  var OWNER_DEPT = {
    'pto.nefteresurs': 'ПТО'
  };

  var DEPT_KEYS = [
    ['ОМТС', ['омтс', 'omts']],
    ['СДО', ['сдо', 'sdo']],
    ['Спецтехника', ['спецтехник', 'спецтех', 'spec']],
    ['ОПП', ['опп', 'opp']],
    ['ПТО', ['пто', 'pto']],
    ['ОТСС', ['отсс', 'otss']]
  ];

  /* Аккаунт владельца -> отдел ('' если не определён).
     Ручное назначение отдела таблице (через карточку) важнее автоматики. */
  function deptOf(d) {
    var key = keyOf(d);
    if (deptOverrides[key]) return deptOverrides[key];
    var owner = norm(d.owner);
    if (!owner) return '';
    if (OWNER_DEPT[owner]) return OWNER_DEPT[owner];
    for (var i = 0; i < DEPT_KEYS.length; i++) {
      var keys = DEPT_KEYS[i][1];
      for (var j = 0; j < keys.length; j++) {
        if (owner.indexOf(keys[j]) >= 0) return DEPT_KEYS[i][0];
      }
    }
    return '';
  }

  function allDepartments() {
    return DEPARTMENTS.concat(customDepts);
  }

  /* Добавить отдел в список. name не задан — спросит через prompt. */
  function addDepartment(name) {
    if (name == null) {
      name = window.prompt('Новый отдел:\nнапример: ОМТС, Логистика, ИТ-отдел');
    }
    if (name === null) return false;
    name = String(name).trim();
    if (!name) return false;
    if (allDepartments().some(function (c) { return norm(c) === norm(name); })) return false;
    customDepts.push(name);
    saveJSON(LS.customDepts, customDepts);
    return true;
  }

  /* Удалить пользовательский отдел (только если нет таблиц). */
  function removeCustomDepartment(name) {
    var counts = {};
    data.forEach(function (d) {
      if (!isOk(d)) return;
      var dep = deptOf(d);
      if (dep) counts[dep] = (counts[dep] || 0) + 1;
    });
    if (counts[name]) {
      window.alert('В отделе «' + name + '» есть таблицы — сначала переназначьте их.');
      return;
    }
    customDepts = customDepts.filter(function (c) { return c !== name; });
    saveJSON(LS.customDepts, customDepts);
    if (state.dept === name) state.dept = 'Все';
    renderList();
  }

  /* Ручное назначение отдела таблице — переживает обновления с Диска. */
  function setTableDept(key, name) {
    if (name === null) return;
    name = String(name).trim();
    if (!name) return;
    var canonical = allDepartments().filter(function (c) { return norm(c) === norm(name); })[0];
    if (!canonical) {
      customDepts.push(name);
      saveJSON(LS.customDepts, customDepts);
      canonical = name;
    }
    deptOverrides[key] = canonical;
    saveJSON(LS.deptOverrides, deptOverrides);
    renderList();
  }

  /* ==================== состояние интерфейса ==================== */

  var state = {
    query: '',
    category: 'Все',
    onlyMine: false,
    dept: loadJSON(LS.dept, 'Все')
  };

  var customFilters = loadJSON(LS.filters, []);
  var activeFilterId = loadJSON(LS.active, null);
  var seen = loadJSON(LS.seen, {});
  var newDays = loadJSON('nr-new-days', 7);
  var editingId = null;

  /* ==================== элементы ==================== */

  function $(id) { return document.getElementById(id); }

  var el = {
    search: $('search'),
    onlyMine: $('only-mine'),
    foundCount: $('found-count'),
    deptChips: $('dept-chips'),
    catChips: $('cat-chips'),
    newChip: $('new-chip'),
    problemsChip: $('problems-chip'),
    newDays: $('new-days'),
    myChips: $('my-chips'),
    addFilter: $('add-filter'),
    myStats: $('my-stats'),
    editor: $('editor'),
    list: $('list'),
    btnUpdate: $('btn-update'),
    btnUpdateText: $('btn-update-text'),
    updateStatus: $('update-status'),
    dataSource: $('data-source'),
    endpointLink: $('endpoint-link')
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

  function fmtDateTime(ts) {
    try {
      return new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return ''; }
  }

  function norm(s) { return (s || '').toLowerCase().replace(/ё/g, 'е'); }

  function normWords(str) {
    return norm(str).split(',').map(function (w) { return w.trim(); }).filter(Boolean);
  }

  function isOk(d) { return d.status !== 'deleted'; }

  /* Скрыта вручную с этого компьютера. */
  function isHidden(d) { return !!hiddenMap[keyOf(d)]; }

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
  function isHiddenMode() { return activeFilterId === '__hidden__'; }

  /* «Новые» — таблицы, появившиеся за последние N дней:
     недавно созданные или недавно добавленные в доступ Снаба. */
  function matchNew(d) {
    if (!isOk(d) || isHidden(d) || !d.modifiedTs) return false;
    return new Date(d.modifiedTs).getTime() >= Date.now() - newDays * 86400000;
  }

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
    var onlyHidden = isHiddenMode();

    return data.filter(function (d) {
      if (onlyHidden) return !isOk(d) || isHidden(d);
      if (!isOk(d) || isHidden(d)) return false;  // удалённые и скрытые не отображаются
      if (onlyNew && !matchNew(d)) return false;
      if (state.dept !== 'Все' && deptOf(d) !== state.dept) return false; // вкладка отдела
      if (state.category !== 'Все' && d.category !== state.category) return false;
      if (state.onlyMine && !d.mine) return false;
      if (q) {
        var hay = norm(d.title + ' ' + d.owner + ' ' + (d.editedBy || ''));
        if (hay.indexOf(q) < 0) return false;
      }
      if (f && !matchFilter(d, f)) return false;
      return true;
    }).sort(function (a, b) {
      var cats = allCategories();
      var ia = cats.indexOf(a.category), ib = cats.indexOf(b.category);
      if (ia < 0) ia = cats.length;
      if (ib < 0) ib = cats.length;
      if (ia !== ib) return ia - ib;
      return String(b.modifiedTs).localeCompare(String(a.modifiedTs));
    });
  }

  /* ==================== рендеринг ==================== */

  function renderDeptChips() {
    var counts = {};
    data.forEach(function (d) {
      if (!isOk(d) || isHidden(d)) return;
      var dep = deptOf(d);
      if (dep) counts[dep] = (counts[dep] || 0) + 1;
    });

    var html = '<button class="chip' + (state.dept === 'Все' ? ' active' : '') + '" data-dept="Все"' +
      ' title="Таблицы всех отделов">Все отделы</button>';
    allDepartments().forEach(function (c) {
      var n = counts[c] || 0;
      var del = (customDepts.indexOf(c) >= 0 && !n)
        ? '<span class="del" data-deldept="' + esc(c) + '" title="Удалить отдел">×</span>'
        : '';
      html += '<button class="chip' + (state.dept === c ? ' active' : '') + '" data-dept="' + esc(c) + '"' +
        ' title="Таблицы отдела «' + esc(c) + '»">' +
        esc(c) + '<span class="n">' + n + '</span>' + del + '</button>';
    });
    html += '<button class="chip chip-add" data-adddept="1" title="Добавить свой отдел">+ Отдел</button>';
    el.deptChips.innerHTML = html;
  }

  /* Фильтр назначений — кнопки (+ добавление и удаление своих категорий). */
  function renderCatChips() {
    var counts = categoriesOf(data);

    var html = '<button class="chip' + (state.category === 'Все' ? ' active' : '') + '" data-cat="Все">Все</button>';
    allCategories().forEach(function (c) {
      if (!counts[c]) return;
      html += '<button class="chip' + (state.category === c ? ' active' : '') + '" data-cat="' + esc(c) + '">' +
        esc(c) + '<span class="n">' + counts[c] + '</span></button>';
    });
    // пустые пользовательские категории видны с крестиком удаления
    customCats.forEach(function (c) {
      if (counts[c]) return;
      html += '<button class="chip chip-custom' + (state.category === c ? ' active' : '') + '" data-cat="' + esc(c) + '">' +
        esc(c) + '<span class="del" data-delcat="' + esc(c) + '" title="Удалить категорию">×</span></button>';
    });
    html += '<button class="chip chip-add" data-addcat="1" title="Добавить свою категорию">+ Категория</button>';
    el.catChips.innerHTML = html;
  }

  /* Выпадающие списки на карточке таблицы: назначение и отдел. */
  function catOptions(d) {
    return allCategories().map(function (c) {
      return '<option value="' + esc(c) + '"' + (c === d.category ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('') + '<option value="__new__">+ новое…</option>';
  }

  function deptOptions(d) {
    var cur = deptOf(d);
    var html = '<option value=""' + (cur ? '' : ' selected') + '>+ отдел</option>';
    html += allDepartments().map(function (c) {
      return '<option value="' + esc(c) + '"' + (c === cur ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    return html + '<option value="__new__">+ новый…</option>';
  }

  function renderModeChips() {
    var totalNew = data.filter(matchNew).length;

    el.newChip.innerHTML = '<button class="chip chip-new' + (isNewMode() ? ' active' : '') + '"' +
      ' data-new="1" title="Таблицы, появившиеся за последние ' + newDays + ' дней: недавно созданные или добавленные в доступ Снаба">Новые<span class="n">' + totalNew + '</span></button>';
    el.newChip.style.display = ''; // кнопка «Новые» — всегда на виду
    if (el.newDays) el.newDays.value = String(newDays);
  }

  function renderMyChips() {
    var html = '';
    customFilters.forEach(function (f) {
      html += '<button class="chip' + (activeFilterId === f.id ? ' nr-active' : '') + '"' +
        ' data-filter="' + f.id + '"' +
        ' title="' + esc(describeFilter(f)) + '">' + esc(f.name) +
        '<span class="edit" data-edit="' + f.id + '" title="Изменить">✎</span>' +
        '<span class="del" data-del="' + f.id + '" title="Удалить">×</span></button>';
    });
    el.myChips.innerHTML = html;
  }

  function renderList() {
    var items = visibleData();
    var okItems = data.filter(function (d) { return isOk(d) && !isHidden(d); });
    var hiddenItems = data.filter(function (d) { return !isOk(d) || isHidden(d); });

    el.foundCount.textContent = items.length;
    renderDeptChips();
    renderCatChips();
    renderModeChips();
    renderMyChips();
    if (el.problemsChip) {
      el.problemsChip.innerHTML = '<button class="chip chip-problem' + (isHiddenMode() ? ' active' : '') + '"' +
        ' data-hidden="1" title="Таблицы, удалённые с Диска или скрытые вами — в реестре не отображаются">Скрытые<span class="n">' + hiddenItems.length + '</span></button>';
      el.problemsChip.style.display = (hiddenItems.length > 0 || isHiddenMode()) ? '' : 'none';
    }

    if (activeFilterId) {
      el.myStats.textContent = 'показано: ' + items.length + ' из ' + okItems.length;
    } else {
      el.myStats.textContent = '';
    }

    if (!items.length) {
      el.list.innerHTML = '<div class="empty">' +
        (isHiddenMode()
          ? 'Скрытых и удалённых таблиц нет — реестр чист.'
          : 'Ничего не найдено. Измените запрос или сбросьте фильтры.') +
        '</div>';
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

    var hiddenMode = isHiddenMode();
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
        var isNew = !seen[d.id] && isOk(d);
        var ownerLine = esc(d.owner) + (d.editedBy && d.editedBy !== d.owner ? ' · изменил(а): ' + esc(d.editedBy) : '');
        var badge = hiddenMode
          ? '<span class="badge-problem">' + (isOk(d) ? 'скрыта' : 'удалена') + '</span>'
          : (isNew ? '<span class="badge-new">NEW</span>' : '');
        var actions = hiddenMode
          ? (isHidden(d) ? '<button class="restore-btn" data-restore="' + esc(keyOf(d)) + '" type="button" title="Вернуть таблицу в реестр">вернуть в реестр</button>' : '')
          : '<button class="hide-btn" data-hide="' + esc(keyOf(d)) + '" type="button" title="Скрыть из реестра у всех пользователей">скрыть</button>';
        html += '<li class="table-card' + (hiddenMode ? ' is-problem' : '') + '"><a href="' + esc(d.url) + '" target="_blank" rel="noreferrer">' +
          '<div class="tc-main">' +
          '<div class="tc-title">' + esc(d.title) + badge + '</div>' +
          '<div class="tc-owner">' + ownerLine + '</div>' +
          '</div>' +
          '<div class="tc-cat">' +
          '<select class="mini-select" data-setcat="' + esc(keyOf(d)) + '" title="Назначение таблицы">' + catOptions(d) + '</select>' +
          '<select class="mini-select mini-dept" data-setdept="' + esc(keyOf(d)) + '" title="Отдел таблицы">' + deptOptions(d) + '</select>' +
          '</div>' +
          '<div class="tc-date">' + esc(fmtDate(d.modifiedTs)) + '<div class="tc-rel">' + esc(relTime(d.modifiedTs)) + '</div></div>' +
          '<div class="tc-access">' + (d.canEdit
            ? '<span class="can-edit">редактирование</span>'
            : '<span class="ro">просмотр</span>') +
          actions + '</div>' +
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
      allCategories().map(function (c) { return '<option' + (c === selected ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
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

  function dataStats() {
    var ok = 0, deleted = 0, hidden = 0;
    data.forEach(function (d) {
      if (isHidden(d)) hidden++;
      if (d.status === 'deleted') deleted++;
      else ok++;
    });
    return { ok: ok, deleted: deleted, hidden: hidden };
  }

  function statusFromData() {
    var s = dataStats();
    var parts = ['таблиц: ' + s.ok];
    if (liveCache && liveCache.ts) parts.unshift('обновлено ' + fmtDateTime(liveCache.ts));
    if (s.hidden) parts.push('скрыто вами: ' + s.hidden);
    if (s.deleted) parts.push('удалённых скрыто: ' + s.deleted);
    el.dataSource.textContent = 'Данные: ' + parts.join(' · ');
  }

  function validatePayload(json) {
    if (!Array.isArray(json)) return null;
    var items = json.filter(function (d) { return d && d.url && d.title; });
    if (!items.length) return null;
    items.forEach(function (d) {
      // ручное назначение пользователя важнее автоматики по имени папки
      d.category = catOverrides[keyOf(d)] || mapCategory(d.category || d.folder || '');
      if (!d.modified && d.modifiedTs) d.modified = String(d.modifiedTs).slice(0, 10);
      d.canEdit = !!d.canEdit;
      d.mine = !!d.mine;
    });
    return items;
  }

  function keyOf(d) {
    return d.id || String(d.url || '').replace(/\?.*$/, '');
  }

  /* Слияние данных с Диска с уже известным реестром:
     - свежие записи обновляют старые (название, даты, владельца) и помечаются
       флагом viaEndpoint — «эту таблицу мы видели на Диске»;
     - если таблица с флагом viaEndpoint не пришла в новой выдаче — доступ
       закрыт или таблица удалена: помечаем status='deleted' (скрывается);
     - записи без флага (старый встроенный снапшот) не трогаем. */
  function mergeWithKnown(items) {
    var fresh = {};
    items.forEach(function (d) { fresh[keyOf(d)] = d; });
    var added = 0, updated = 0, gone = 0;

    var merged = data.map(function (old) {
      var k = keyOf(old);
      var f = fresh[k];
      if (!f) {
        if (old.viaEndpoint && old.status !== 'deleted') {
          var goneRec = {};
          for (var p in old) goneRec[p] = old[p];
          goneRec.status = 'deleted';
          gone++;
          return goneRec;
        }
        return old;
      }
      delete fresh[k];
      updated++;
      var rec = {};
      for (var q in old) rec[q] = old[q];
      for (var r in f) rec[r] = f[r];
      rec.status = 'ok';
      rec.viaEndpoint = 1;
      return rec;
    });

    Object.keys(fresh).forEach(function (k) {
      var d = fresh[k];
      d.status = 'ok';
      d.category = catOverrides[k] || d.category; // d.category уже нормализована в validatePayload
      d.viaEndpoint = 1;
      merged.push(d);
      added++;
    });

    return { items: merged, added: added, updated: updated, gone: gone };
  }

  /* Скрыть таблицу из реестра: сразу в этом браузере + на сервере
     (чтобы скрылось у всех, кто открыл сайт). */
  function hideTable(key) {
    hiddenMap[key] = 1;
    saveJSON(LS.hidden, hiddenMap);
    renderList();
    statusFromData();
    syncHide('hide', key);
  }

  /* Вернуть скрытую таблицу в реестр — локально и на сервере. */
  function restoreTable(key) {
    delete hiddenMap[key];
    saveJSON(LS.hidden, hiddenMap);
    renderList();
    statusFromData();
    syncHide('show', key);
  }

  /* Отправить hide/show на Apps Script (fire-and-forget). */
  function syncHide(action, key) {
    var endpoint = getEndpoint();
    if (!endpoint || typeof fetch !== 'function') return;
    try {
      fetch(endpoint, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: action, key: key })
      }).catch(function () {});
    } catch (e) {}
  }

  /* Подтянуть с сервера список скрытых таблиц и применить его здесь.
     Серверный список — главный: скрытие с одного компьютера
     появляется на всех остальных. */
  function syncHiddenFromServer() {
    var endpoint = getEndpoint();
    if (!endpoint || typeof fetch !== 'function') return;
    fetch(endpoint + '?action=hidden', { redirect: 'follow', cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (arr) {
        if (!Array.isArray(arr)) return;
        // старая версия скрипта отдаёт здесь список таблиц, а не ключи —
        // такой ответ игнорируем, чтобы не потерять локальные скрытия
        if (!arr.every(function (k) { return typeof k === 'string' || typeof k === 'number'; })) return;
        hiddenMap = {};
        arr.forEach(function (k) { hiddenMap[String(k)] = 1; });
        saveJSON(LS.hidden, hiddenMap);
        renderList();
        statusFromData();
      })
      .catch(function () {});
  }

  /* Адрес веб-приложения Apps Script, зашитый в сайт: работает на всех
     компьютерах без ручного подключения. Значение из localStorage
     (кнопка «Подключить Google Диск») имеет приоритет — для тестов. */
  var DEFAULT_ENDPOINT = 'https://script.google.com/macros/s/AKfycbzKyg3u2pBEiH00L2gQAaiEC1EDiKTA5a-je9dtr59DzjZJsUiW3Ecnw974wEZIfWz7/exec';

  function getEndpoint() {
    try {
      var custom = (localStorage.getItem(LS.endpoint) || '').trim();
      return custom || DEFAULT_ENDPOINT;
    } catch (e) { return DEFAULT_ENDPOINT; }
  }

  function refreshRegistry() {
    if (typeof fetch !== 'function') {
      setStatus('Браузер не поддерживает обращение к сети (нет fetch). Обновите браузер.', true);
      return;
    }
    var endpoint = getEndpoint();
    if (!endpoint) {
      setStatus('Google Диск не подключён. Нажмите «Подключить Google Диск» и вставьте URL веб-приложения Apps Script (…/exec).', true);
      return;
    }
    el.btnUpdate.disabled = true;
    el.btnUpdateText.textContent = 'Обновление…';
    setStatus('Запрашиваем данные с Google Диска…', false);

    fetch(endpoint, { redirect: 'follow', cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (json) {
        var items = validatePayload(json);
        if (!items) throw new Error('Непонятный ответ: ожидался список таблиц');

        var res = mergeWithKnown(items);
        data = res.items;
        liveCache = { ts: Date.now(), items: data };
        saveJSON(LS.live, liveCache);

        renderList();
        statusFromData();
        syncHiddenFromServer(); // подтянуть скрытые на других компьютерах

        var s = dataStats();
        setStatus('Реестр обновлён: ' + s.ok + ' таблиц' +
          (res.added ? ' · новых с Диска: ' + res.added : '') +
          (res.gone ? ' · пропало с Диска (скрыто): ' + res.gone : '') +
          (s.deleted ? ' · всего скрыто удалённых: ' + s.deleted : '') +
          '. Фильтры применены автоматически.', false);
      })
      .catch(function (err) {
        setStatus('Не удалось обновить: ' + (err && err.message ? err.message : err) +
          '. Проверьте интернет и нажмите ещё раз.', true);
      })
      .finally(function () {
        el.btnUpdate.disabled = false;
        el.btnUpdateText.textContent = 'Обновить реестр';
      });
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
    if (e.target.closest('[data-addcat]')) { if (addCategory()) renderList(); return; }
    var del = e.target.closest('[data-delcat]');
    if (del) {
      e.stopPropagation();
      removeCustomCategory(del.getAttribute('data-delcat'));
      return;
    }
    var b = e.target.closest('[data-cat]');
    if (!b) return;
    state.category = b.getAttribute('data-cat');
    renderList();
  });

  // скрытие и возврат таблиц (кнопки на карточках) — только по коду
  var ADMIN_PIN = '1055';
  var PIN_SESSION_KEY = 'nr-pin-ok';

  function isPinOk() {
    try { return sessionStorage.getItem(PIN_SESSION_KEY) === '1'; } catch (e) { return false; }
  }

  /* Спросить код перед действием. Код спрашивается один раз за сеанс:
     пока открыта вкладка, повторно не запрашиваем. */
  function requestPin(then) {
    if (isPinOk()) { then(); return; }
    if (document.getElementById('pin-overlay')) return;
    var ov = document.createElement('div');
    ov.id = 'pin-overlay';
    ov.setAttribute('style', 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:1000;display:flex;align-items:center;justify-content:center;');
    ov.innerHTML = '<div style="background:#fff;border-radius:12px;padding:22px 24px;width:280px;box-shadow:0 10px 40px rgba(0,0,0,.25);font-family:inherit;">' +
      '<p style="margin:0 0 12px;font-size:15px;font-weight:600;">Скрытие и возврат таблиц — только для администратора</p>' +
      '<input type="password" id="pin-input" inputmode="numeric" autocomplete="off" placeholder="код" style="width:100%;padding:10px 12px;font-size:16px;border:1px solid #d0d0d0;border-radius:8px;box-sizing:border-box;">' +
      '<div id="pin-err" style="display:none;color:#c00;font-size:13px;margin-top:8px;">Неверный код</div>' +
      '<div style="display:flex;gap:10px;margin-top:14px;">' +
      '<button type="button" id="pin-ok" style="flex:1;padding:10px;border:none;border-radius:8px;background:#1a1a1a;color:#fff;font-size:14px;cursor:pointer;">Готово</button>' +
      '<button type="button" id="pin-cancel" style="flex:1;padding:10px;border:1px solid #d0d0d0;border-radius:8px;background:#fff;font-size:14px;cursor:pointer;">Отмена</button>' +
      '</div></div>';
    document.body.appendChild(ov);
    var input = ov.querySelector('#pin-input');
    setTimeout(function () { input.focus(); }, 50);
    function close() {
      ov.remove();
      document.removeEventListener('keydown', onEsc);
    }
    function onEsc(ev) { if (ev.key === 'Escape') close(); }
    document.addEventListener('keydown', onEsc);
    function submit() {
      if (input.value === ADMIN_PIN) {
        try { sessionStorage.setItem(PIN_SESSION_KEY, '1'); } catch (e) {}
        close();
        then();
      } else {
        ov.querySelector('#pin-err').style.display = 'block';
        input.value = '';
        input.focus();
      }
    }
    ov.querySelector('#pin-ok').addEventListener('click', submit);
    input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); submit(); } });
    ov.querySelector('#pin-cancel').addEventListener('click', close);
    ov.addEventListener('mousedown', function (ev) { if (ev.target === ov) close(); });
  }

  el.list.addEventListener('click', function (e) {
    var hb = e.target.closest('[data-hide]');
    if (hb) {
      e.preventDefault();
      e.stopPropagation();
      var hideKey = hb.getAttribute('data-hide');
      requestPin(function () { hideTable(hideKey); });
      return;
    }
    var rb = e.target.closest('[data-restore]');
    if (rb) {
      e.preventDefault();
      e.stopPropagation();
      var restoreKey = rb.getAttribute('data-restore');
      requestPin(function () { restoreTable(restoreKey); });
    }
  });

  // выпадающие списки на карточках: назначение и отдел таблицы
  el.list.addEventListener('change', function (e) {
    var cs = e.target.closest('[data-setcat]');
    if (cs) {
      var val = cs.value;
      if (val === '__new__') {
        val = window.prompt('Новая категория (назначение) таблиц:');
        if (val === null) { renderList(); return; } // отмена — вернуть прежнее значение
      }
      setTableCategory(cs.getAttribute('data-setcat'), val);
      return;
    }
    var ds = e.target.closest('[data-setdept]');
    if (ds) {
      var dval = ds.value;
      var dkey = ds.getAttribute('data-setdept');
      if (dval === '__new__') {
        dval = window.prompt('Новый отдел:');
        if (dval === null) { renderList(); return; }
        setTableDept(dkey, dval);
      } else if (dval === '') {
        // «+ отдел» — снять назначение отдела с таблицы
        delete deptOverrides[dkey];
        saveJSON(LS.deptOverrides, deptOverrides);
        renderList();
      } else {
        setTableDept(dkey, dval);
      }
    }
  });

  // вкладки отделов: выбор запоминается в браузере — отдел открыл вкладку один раз,
  // и при следующих заходах видит сразу только свои таблицы
  el.deptChips.addEventListener('click', function (e) {
    if (e.target.closest('[data-adddept]')) {
      if (addDepartment()) renderList();
      return;
    }
    var del = e.target.closest('[data-deldept]');
    if (del) {
      e.stopPropagation();
      removeCustomDepartment(del.getAttribute('data-deldept'));
      return;
    }
    var b = e.target.closest('[data-dept]');
    if (!b) return;
    state.dept = b.getAttribute('data-dept');
    saveJSON(LS.dept, state.dept);
    renderList();
  });

  el.newChip.addEventListener('click', function (e) {
    if (!e.target.closest('[data-new]')) return;
    setActive(isNewMode() ? null : '__new__');
  });

  if (el.newDays) {
    el.newDays.addEventListener('change', function () {
      newDays = parseInt(el.newDays.value, 10) || 7;
      saveJSON('nr-new-days', newDays);
      renderList();
    });
  }

  el.problemsChip.addEventListener('click', function (e) {
    if (!e.target.closest('[data-hidden]')) return;
    setActive(isHiddenMode() ? null : '__hidden__');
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

  el.addFilter.addEventListener('click', function () { openEditor(null); });
  $('save-filter').addEventListener('click', saveEditor);
  $('cancel-filter').addEventListener('click', closeEditor);

  el.btnUpdate.addEventListener('click', refreshRegistry);

  if (el.endpointLink) {
    el.endpointLink.addEventListener('click', function () {
      var current = getEndpoint();
      var url = window.prompt(
        'URL веб-приложения Apps Script (…/exec) — реестр будет брать данные прямо с Диска.\n' +
        'Оставьте пустым и нажмите OK, чтобы отключить подключение.\n' +
        'Текущий:' + (current ? '\n' + current : ' не подключён'),
        current || ''
      );
      if (url === null) return;
      url = url.trim();
      try {
        if (url) localStorage.setItem(LS.endpoint, url);
        else localStorage.removeItem(LS.endpoint);
      } catch (e) {}
      refreshRegistry();
    });
    // подсветка состояния подключения
    el.endpointLink.textContent = getEndpoint() ? 'Диск подключён ✓ (изменить)' : 'Подключить Google Диск';
  }

  window.addEventListener('pagehide', function () {
    if (!loadJSON(LS.seenFresh, false)) return;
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
    syncHiddenFromServer(); // если Диск подключён — при открытии страницы
                            // подтянем таблицы, скрытые на других компьютерах
  }

  boot();
})();

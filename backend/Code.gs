/**
 * Реестр таблиц Нефтересурс — веб-приложение для автообновления сайта.
 *
 * Что делает: находит ВСЕ Google-таблицы, доступные вашему аккаунту
 * (и в «Моём диске», и во всех общих дисках) и отдаёт их списком (JSON).
 * Сайт (кнопка «Обновить реестр») запрашивает этот список и перерисовывает
 * реестр: новые таблицы, удаления и переименования видны сразу.
 *
 * Категория таблицы = имя папки, в которой она лежит (первого уровня
 * в её диске). Таблицы без папки попадают в «Прочее».
 *
 * НАСТРОЙКА (один раз, ~5 минут):
 * 1. https://script.google.com → «Новый проект» (имя: реестр).
 * 2. Вставьте этот файл вместо кода по умолчанию.
 * 3. В левой панели редактора нажмите «+» рядом с «Сервисы» и добавьте
 *    «Google Drive API» — без него скрипт не увидит файлы.
 * 4. Сохраните (Ctrl+S).
 * 5. «Развернуть» → «Новое развёртывание» → тип «Веб-приложие»:
 *    запуск от имени «Я», доступ «Все». Подтвердите доступы.
 * 6. Скопируйте URL вида …/exec и вставьте на сайте по ссылке
 *    «Подключить Google Диск» (под кнопкой «Обновить реестр»).
 */

function doGet(e) {
  // служебный запрос: список ключей скрытых из реестра таблиц
  var action = e && e.parameter && e.parameter.action;
  if (action === 'hidden') {
    return jsonOut(getHidden());
  }

  // 1. все таблицы, видимые аккаунту: «Мой Диск» + все общие диски
  var files = [];
  var pageToken = null;
  do {
    var resp = Drive.Files.list({
      q: "mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false",
      fields: 'files(id,name,modifiedTime,owners,lastModifyingUser,webViewLink,capabilities,size,parents),nextPageToken',
      orderBy: 'modifiedTime desc',
      pageSize: 1000,
      pageToken: pageToken,
      corpora: 'allDrives',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    });
    files = files.concat(resp.files || []);
    pageToken = resp.nextPageToken;
  } while (pageToken);

  // 2. имена родительских папок — станут категориями
  var parentIds = {};
  files.forEach(function (f) {
    (f.parents || []).forEach(function (p) { parentIds[p] = 1; });
  });
  var parentNames = {};
  Object.keys(parentIds).forEach(function (id) {
    try {
      parentNames[id] = Drive.Files.get(id, { fields: 'name', supportsAllDrives: true }).name;
    } catch (e) {
      parentNames[id] = '';
    }
  });

  // 3. формируем список в формате сайта
  var seen = {};
  var items = [];
  files.forEach(function (f) {
    if (seen[f.id]) return;
    seen[f.id] = 1;

    var owner = f.owners && f.owners[0]
      ? (f.owners[0].displayName || emailPrefix(f.owners[0].emailAddress)) : '';
    var editedBy = f.lastModifyingUser
      ? (f.lastModifyingUser.displayName || emailPrefix(f.lastModifyingUser.emailAddress)) : '';
    var parentId = (f.parents || [])[0];
    var parentName = (parentId && parentNames[parentId]) || '';
    // папки-корни дисков («Мой диск» и корни общих дисков) не считаем категорией
    var category = (!parentName || parentName === 'Мой диск' || parentName === 'My Drive')
      ? 'Прочее'
      : parentName;

    items.push({
      id: f.id,
      title: f.name,
      category: category,
      modified: String(f.modifiedTime || '').slice(0, 10),
      modifiedTs: f.modifiedTime,
      owner: owner,
      editedBy: editedBy,
      canEdit: !!(f.capabilities && f.capabilities.canEdit),
      mine: !!(f.owners && f.owners[0] && f.owners[0].me),
      url: String(f.webViewLink || '').split('?')[0],
      sizeKb: Math.round((Number(f.size) || 0) / 1024)
    });
  });

  return jsonOut(items);
}

/**
 * Скрытие/возврат таблиц в реестре. Сайт шлёт JSON:
 *   { "action": "hide" | "show", "key": "<id таблицы>" }
 * Список скрытых хранится в свойствах скрипта — общий для всех,
 * кто открыл сайт (в отличие от локальных скрытий в браузере).
 */
function doPost(e) {
  var hidden = getHidden();
  var map = {};
  hidden.forEach(function (k) { map[k] = 1; });
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var key = String(body.key || '');
    if (key) {
      if (body.action === 'hide') map[key] = 1;
      if (body.action === 'show') delete map[key];
    }
  } catch (err) {}
  hidden = Object.keys(map);
  PropertiesService.getScriptProperties().setProperty('HIDDEN_TABLES', JSON.stringify(hidden));
  return jsonOut({ ok: true, hidden: hidden });
}

/** Ключи таблиц, скрытых из реестра. */
function getHidden() {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty('HIDDEN_TABLES') || '[]');
  } catch (err) { return []; }
}

function jsonOut(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

/** «ivan.petrov@gmail.com» -> «ivan.petrov». */
function emailPrefix(email) {
  return String(email || '').split('@')[0];
}

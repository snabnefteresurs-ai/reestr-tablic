/**
 * Реестр таблиц Нефтересурс — веб-приложение для автообновления сайта.
 *
 * Что делает: читает структуру папок на Google Диске и отдаёт JSON-список
 * всех Google-таблиц. Сайт (кнопка «Обновить реестр») запрашивает этот JSON
 * и перерисовывает реестр.
 *
 * НАСТРОЙКА (один раз, ~5 минут):
 * 1. Откройте https://script.google.com → «Новый проект».
 * 2. Вставьте этот файл вместо кода по умолчанию.
 * 3. В настройках проекта (шестерёнка → «Настройки проекта») включите
 *    «Показывать файл манифеста» и приведите appsscript.json в соответствие
 *    с файлом backend/appsscript.json из репозитория (нужен scope drive.readonly).
 * 4. Укажите ROOT_FOLDER_ID ниже — ID корневой папки с таблицами
 *    (из URL папки: drive.google.com/drive/folders/ВОТ_ЭТО_ID).
 * 5. «Развернуть» → «Новое развёртывание» → тип «Веб-приложие»:
 *    - описание: реестр
 *    - запуск от имени: Я
 *    - у кого есть доступ: Все
 * 6. Скопируйте URL вида https://script.google.com/macros/s/…/exec
 *    и вставьте его на сайте в окне «Обновить реестр».
 *
 * Структура папок: каждая подпапка корневой папки = категория реестра.
 * Таблицы, лежащие прямо в корне, попадают в категорию «Прочее».
 */

// ID корневой папки с таблицами.
// 'root' = весь «Мой Диск» (подпапки = категории, таблицы в корне = «Прочее»).
// Можно указать ID конкретной папки из её URL: drive.google.com/drive/folders/ВОТ_ЭТО_ID
var ROOT_FOLDER_ID = 'root';

// Таблицы, найденные в корне, попадут в эту категорию
var ROOT_CATEGORY = 'Прочее';

function doGet() {
  var items = [];

  // подпапки корня = категории
  var folders = listFolders(ROOT_FOLDER_ID);
  folders.forEach(function (f) {
    items = items.concat(listSpreadsheets(f.id, f.name));
  });

  // таблицы прямо в корне
  items = items.concat(listSpreadsheets(ROOT_FOLDER_ID, ROOT_CATEGORY));

  // выкидываем дубликаты (папка может содержать ярлык на таблицу из корня)
  var seen = {};
  items = items.filter(function (d) {
    if (seen[d.id]) return false;
    seen[d.id] = 1;
    return true;
  });

  return ContentService
    .createTextOutput(JSON.stringify(items))
    .setMimeType(ContentService.MimeType.JSON);
}

/** Список подпапок папки (не включая корзину). */
function listFolders(parentId) {
  var out = [];
  var pageToken = null;
  do {
    var resp = Drive.Files.list({
      q: "'" + parentId + "' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false",
      fields: 'files(id,name),nextPageToken',
      pageToken: pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    });
    (resp.files || []).forEach(function (f) { out.push(f); });
    pageToken = resp.nextPageToken;
  } while (pageToken);
  return out;
}

/** Список Google-таблиц в папке в формате сайта. */
function listSpreadsheets(folderId, category) {
  var out = [];
  var pageToken = null;
  do {
    var resp = Drive.Files.list({
      q: "'" + folderId + "' in parents and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false",
      fields: 'files(id,name,modifiedTime,owners,lastModifyingUser,webViewLink,capabilities,size),nextPageToken',
      orderBy: 'modifiedTime desc',
      pageSize: 1000,
      pageToken: pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    });
    (resp.files || []).forEach(function (f) {
      var owner = f.owners && f.owners[0] ? (f.owners[0].displayName || emailPrefix(f.owners[0].emailAddress)) : '';
      var editedBy = f.lastModifyingUser
        ? (f.lastModifyingUser.displayName || emailPrefix(f.lastModifyingUser.emailAddress))
        : '';
      out.push({
        id: f.id,
        title: f.name,
        category: category,
        modified: String(f.modifiedTime || '').slice(0, 10),
        modifiedTs: f.modifiedTime,
        owner: owner,
        editedBy: editedBy,
        canEdit: !!(f.capabilities && f.capabilities.canEdit),
        mine: !!(f.owners && f.owners[0] && f.owners[0].me),
        url: f.webViewLink,
        sizeKb: Math.round((Number(f.size) || 0) / 1024)
      });
    });
    pageToken = resp.nextPageToken;
  } while (pageToken);
  return out;
}

/** «ivan.petrov@gmail.com» -> «ivan.petrov». */
function emailPrefix(email) {
  return String(email || '').split('@')[0];
}

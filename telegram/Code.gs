/**
 * Приймає заявки з сайту і пересилає їх у Telegram.
 * Якщо скрипт створено з Google-таблиці, кожна заявка також записується в неї рядком.
 *
 * Налаштування (Project Settings → Script properties):
 *   BOT_TOKEN — ключ бота від @BotFather (нікому не показувати)
 *   CHAT_ID   — куди надсилати заявки (дізнатися: запустити функцію getChatId)
 *   SITE_NAME — назва, яка буде в заголовку повідомлення, наприклад «Tanos»
 */

var MAX_LEN = 500; // обрізаємо занадто довгі поля

// Перелік полів, які приймаємо з сайту, і їхні підписи в повідомленні.
var FIELDS = [
  ['type', 'Тип'],
  ['zone', 'Зона'],
  ['players', 'Гравців'],
  ['date', 'Дата'],
  ['time', 'Час'],
  ['duration', 'Тривалість'],
  ['estimate', 'Орієнтовна сума'],
  ['topic', 'Що цікавить'],
  ['name', "Ім'я"],
  ['phone', 'Телефон'],
  ['message', 'Коментар'],
  ['page', 'Сторінка']
];

function doPost(e) {
  try {
    var data = parseBody_(e);

    // Захист від ботів: приховане поле "website" люди не заповнюють.
    if (data.website) return json_({ ok: true });

    var phoneDigits = String(data.phone || '').replace(/\D/g, '');
    if (phoneDigits.length < 10) return json_({ ok: false, error: 'phone' });

    // Захист від флуду: не більше 5 заявок на хвилину з одного номера.
    var cache = CacheService.getScriptCache();
    var key = 'p' + phoneDigits;
    var count = Number(cache.get(key) || 0);
    if (count >= 5) return json_({ ok: false, error: 'rate' });
    cache.put(key, String(count + 1), 60);

    var props = PropertiesService.getScriptProperties();
    var title = data.type === 'booking' ? '🎮 Нова бронь' : '📩 Нова заявка';
    var lines = ['<b>' + title + ' — ' + esc_(props.getProperty('SITE_NAME') || 'сайт') + '</b>'];
    FIELDS.forEach(function (f) {
      if (f[0] === 'type' || f[0] === 'page') return;
      var v = clean_(data[f[0]]);
      if (v) lines.push(f[1] + ': ' + esc_(v));
    });

    sendTelegram_(lines.join('\n'));
    logToSheet_(data);
    return json_({ ok: true });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'server' });
  }
}

// Відкрийте URL веб-застосунку в браузері — якщо бачите {"ok":true,...}, скрипт працює.
function doGet() {
  return json_({ ok: true, service: 'site-forms' });
}

/** Запустіть вручну після того, як написали боту /start. CHAT_ID з'явиться в журналі виконання. */
function getChatId() {
  var token = PropertiesService.getScriptProperties().getProperty('BOT_TOKEN');
  if (!token) throw new Error('Спочатку додайте BOT_TOKEN у Script properties');
  var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/getUpdates');
  var updates = JSON.parse(res.getContentText()).result || [];
  if (!updates.length) {
    console.log('Повідомлень немає. Напишіть боту /start (або додайте його в групу і напишіть щось там) і запустіть ще раз.');
    return;
  }
  var seen = {};
  updates.forEach(function (u) {
    var m = u.message || u.channel_post || u.my_chat_member;
    if (m && m.chat && !seen[m.chat.id]) {
      seen[m.chat.id] = true;
      console.log('CHAT_ID: ' + m.chat.id + '  (' + (m.chat.title || m.chat.first_name || m.chat.type) + ')');
    }
  });
}

/** Перевірка: надсилає тестове повідомлення в Telegram. */
function testMessage() {
  sendTelegram_('✅ Тест: заявки з сайту будуть приходити сюди.');
  console.log('Надіслано. Перевірте Telegram.');
}

// ---------- допоміжні функції ----------

function parseBody_(e) {
  var raw = (e && e.postData && e.postData.contents) || '';
  var data = {};
  try { data = JSON.parse(raw); } catch (x) { data = (e && e.parameter) || {}; }
  var out = {};
  FIELDS.forEach(function (f) { if (data[f[0]] != null) out[f[0]] = data[f[0]]; });
  out.website = data.website || '';
  return out;
}

function clean_(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B-\u001F]/g, '').trim().slice(0, MAX_LEN);
}

function esc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sendTelegram_(text) {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('BOT_TOKEN');
  var chatId = props.getProperty('CHAT_ID');
  if (!token || !chatId) throw new Error('Додайте BOT_TOKEN і CHAT_ID у Script properties');
  var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ chat_id: chatId, text: text, parse_mode: 'HTML', disable_web_page_preview: true }),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('Telegram: ' + res.getContentText());
}

function logToSheet_(data) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return; // скрипт створено не з таблиці — просто пропускаємо
  var sh = ss.getSheetByName('Заявки') || ss.insertSheet('Заявки');
  if (sh.getLastRow() === 0) {
    sh.appendRow(['Отримано'].concat(FIELDS.map(function (f) { return f[1]; })));
  }
  sh.appendRow([new Date()].concat(FIELDS.map(function (f) {
    var v = clean_(data[f[0]]);
    return /^[=+\-@]/.test(v) ? "'" + v : v; // щоб текст не сприймався таблицею як формула
  })));
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

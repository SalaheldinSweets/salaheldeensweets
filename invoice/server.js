/**
 * server.js
 * خادم بسيط ومنفصل مسؤول فقط عن أمرين:
 *   1) توليد رقم فاتورة فريد ومتسلسل بشكل موثوق (مصدر الحقيقة الوحيد للترقيم).
 *   2) ضمان عدم تكرار الرقم حتى لو أعاد المتصفح نفس الطلب (بسبب انقطاع شبكة/فقدان الرد).
 *
 * لا يتعامل هذا الملف مع واتساب إطلاقاً — بناء الرسالة وفتح واتساب يحدث في المتصفح (index.html)
 * لأن فتح روابط deep-link يجب أن يتم من داخل الجهاز نفسه، وليس من خادم.
 */

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

// ---------- التخزين ----------
const DATA_DIR = path.join(__dirname, 'data');
const COUNTER_FILE = path.join(DATA_DIR, 'counter.json');
const LOG_FILE = path.join(DATA_DIR, 'processed_requests.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(COUNTER_FILE)) {
  fs.writeFileSync(COUNTER_FILE, JSON.stringify({ lastNumber: 0 }, null, 2));
}
if (!fs.existsSync(LOG_FILE)) {
  fs.writeFileSync(LOG_FILE, JSON.stringify({}, null, 2));
}

function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// كتابة "ذرية": نكتب في ملف مؤقت ثم نستبدل الملف الأصلي دفعة واحدة.
// هذا يمنع تلف الملف (وبالتالي إعادة الترقيم من الصفر) لو انقطعت العملية في منتصف الكتابة.
function writeJSONAtomic(file, data) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// قفل بسيط في الذاكرة لتسلسل عمليات الكتابة (Node واحد الخيط، لكن fs غير متزامن،
// لذا نحتاج لضمان عدم تنفيذ عمليتين على الملف في نفس اللحظة).
let writeQueue = Promise.resolve();
function withLock(taskFn) {
  const run = writeQueue.then(taskFn, taskFn);
  writeQueue = run.then(() => {}, () => {});
  return run;
}

function formatNumber(n) {
  return 'INV-' + String(n).padStart(6, '0');
}

// ---------- المسارات ----------

// فحص الاتصال (يستخدمه المتصفح لمعرفة هل الخادم متاح أم لا)
app.get('/api/health', (req, res) => {
  res.json({ ok: true, time: Date.now() });
});

// معاينة الرقم القادم فقط (بدون حجزه) — تستخدم لعرض "الرقم المتوقع" في الواجهة
app.get('/api/invoice/next-number', (req, res) => {
  const counter = readJSON(COUNTER_FILE);
  const next = counter.lastNumber + 1;
  res.json({ number: next, formatted: formatNumber(next) });
});

/**
 * تثبيت رقم الفاتورة فعلياً.
 * يجب أن يرسل المتصفح "clientRequestId" فريد يولّده مرة واحدة لكل فاتورة (مثلاً UUID)
 * ويحتفظ به محلياً. لو تكرر نفس الطلب (لأن الرد الأول ضاع بسبب انقطاع الشبكة)
 * فسنعيد نفس الرقم القديم بدل توليد رقم جديد — هذا هو الحل لمشكلة التكرار/القفزات.
 */
app.post('/api/invoice/confirm', async (req, res) => {
  const { clientRequestId } = req.body || {};

  if (!clientRequestId || typeof clientRequestId !== 'string') {
    return res.status(400).json({ error: 'clientRequestId مطلوب' });
  }

  try {
    const result = await withLock(() => {
      const log = readJSON(LOG_FILE);

      // هذا الطلب تم تنفيذه من قبل؟ أعد نفس الرقم بدل توليد رقم جديد.
      if (log[clientRequestId]) {
        return { number: log[clientRequestId], duplicate: true };
      }

      const counter = readJSON(COUNTER_FILE);
      const newNumber = counter.lastNumber + 1;

      counter.lastNumber = newNumber;
      writeJSONAtomic(COUNTER_FILE, counter);

      log[clientRequestId] = newNumber;
      writeJSONAtomic(LOG_FILE, log);

      return { number: newNumber, duplicate: false };
    });

    res.json({ ...result, formatted: formatNumber(result.number) });
  } catch (err) {
    console.error('خطأ أثناء تثبيت رقم الفاتورة:', err);
    res.status(500).json({ error: 'تعذر تثبيت رقم الفاتورة، حاول مرة أخرى' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`✅ الخادم يعمل على http://localhost:${PORT}`);
});

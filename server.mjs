import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const { ADMIN_CODE, STUDENT_CODE, RAILWAY_ENVIRONMENT_ID, RAILWAY_VOLUME_MOUNT_PATH } = process.env;
if (RAILWAY_ENVIRONMENT_ID && !RAILWAY_VOLUME_MOUNT_PATH) {
  throw new Error('Attach a Railway volume before starting the service.');
}
if ((RAILWAY_ENVIRONMENT_ID || ADMIN_CODE !== undefined || STUDENT_CODE !== undefined) &&
    (!/^[A-Za-z0-9_-]{16,128}$/.test(ADMIN_CODE ?? '') ||
     !/^[A-Za-z0-9_-]{16,128}$/.test(STUDENT_CODE ?? '') || ADMIN_CODE === STUDENT_CODE)) {
  throw new Error('Set distinct ADMIN_CODE and STUDENT_CODE values of 16–128 URL-safe characters.');
}
const dataPath = process.env.DATA_DIR || RAILWAY_VOLUME_MOUNT_PATH;
const data = dataPath ? pathToFileURL(resolve(dataPath) + sep) : new URL('./data/', import.meta.url);
mkdirSync(data, { recursive: true });
const credentials = new URL('access.json', data);
let keys = { admin: ADMIN_CODE, student: STUDENT_CODE };
if (!ADMIN_CODE) {
  try {
    writeFileSync(credentials, JSON.stringify({
      admin: randomBytes(12).toString('hex'),
      student: randomBytes(12).toString('hex'),
    }, null, 2), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  keys = JSON.parse(readFileSync(credentials, 'utf8'));
}
const db = new DatabaseSync(new URL('exams.sqlite', data));
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS exams (
    id TEXT PRIMARY KEY, date TEXT NOT NULL, title TEXT NOT NULL, questions TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY, exam_id TEXT NOT NULL REFERENCES exams(id),
    submitted_at TEXT NOT NULL, answers TEXT NOT NULL, score INTEGER NOT NULL
  );
`);
const exams = db.prepare('SELECT * FROM exams ORDER BY date DESC, rowid DESC');
const examById = db.prepare('SELECT * FROM exams WHERE id = ?');
const insertExam = db.prepare('INSERT INTO exams VALUES (?, ?, ?, ?)');
const attempts = db.prepare('SELECT * FROM attempts WHERE exam_id = ? ORDER BY rowid DESC');
const insertAttempt = db.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?)');
const page = readFileSync(new URL('./index.html', import.meta.url));
const validChoice = value => Number.isInteger(value) && value >= 1 && value <= 5;
const validChoiceSet = (value, count) => Array.isArray(value) && value.length === count &&
  value.every(validChoice) && new Set(value).size === count;
const matches = (value, key) => {
  const supplied = Buffer.from(value ?? '');
  const expected = Buffer.from(key);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const render = promisify(execFile);
const pdfSources = new URL('pdf-sources.json', data);
const bookIds = ['1', '2', '3'];
const questionKeys = JSON.parse(process.env.WORKBOOK_QUESTION_KEYS || '{}');
const normalize = answer => answer.normalize('NFKC').replace(/\s+/gu, '').replace(/−/gu, '-');
const validShort = value => typeof value === 'string' && value.length <= 300 && !!normalize(value);
const isCorrect = (answer, expected) => typeof expected === 'string'
  ? normalize(answer) === normalize(expected)
  : Array.isArray(expected)
    ? validChoiceSet(answer, expected.length) && expected.every(value => answer.includes(value))
    : answer === expected;

function readPdfSources() {
  try {
    return JSON.parse(readFileSync(pdfSources, 'utf8'));
  } catch {
    throw fail(503, '문제집 PDF 연결 설정을 확인해 주세요.');
  }
}

async function pdfPage(book, value, crop = []) {
  const sources = readPdfSources();
  const source = sources[book];
  if (!source?.path || !Number.isSafeInteger(source.pages)) {
    throw fail(503, '문제집 PDF 연결 설정을 확인해 주세요.');
  }
  const offset = source.pageOffset ?? 0;
  if (!Number.isSafeInteger(offset)) throw fail(503, '문제집 쪽수 설정을 확인해 주세요.');
  const number = Number(value) + offset;
  if (!/^[1-9]\d*$/.test(value ?? '') || !Number.isSafeInteger(number) || number < 1 || number > source.pages) {
    throw fail(400, `쪽 번호를 ${Math.max(1, 1 - offset)}~${source.pages - offset} 사이로 입력해 주세요.`);
  }
  try {
    const { stdout } = await render(sources.renderer, [
      '-f', String(number), '-l', String(number), '-r', '155', ...crop, '-jpeg', '-singlefile', source.path,
    ], { encoding: 'buffer', timeout: 15000, maxBuffer: 5_000_000, windowsHide: true });
    if (stdout[0] !== 255 || stdout[1] !== 216) throw new Error('Missing JPEG output');
    return stdout;
  } catch {
    throw fail(503, 'PDF 페이지를 열 수 없습니다. 원본 파일과 변환 도구가 있는지 확인해 주세요.');
  }
}

const jpeg = bytes => 'data:image/jpeg;base64,' + bytes.toString('base64');
const windows = process.platform === 'win32';
const scanScript = fileURLToPath(new URL(windows ? './scan-questions.ps1' : './scan-questions.py', import.meta.url));

async function scanPage(book, pageNumber) {
  const bytes = await pdfPage(book, pageNumber);
  const temp = new URL('scan-' + randomUUID() + '.jpg', data);
  await writeFile(temp, bytes);
  try {
    const imagePath = fileURLToPath(temp);
    const args = windows ? [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scanScript,
      '-ImagePath', imagePath,
    ] : [scanScript, imagePath];
    const { stdout } = await render(windows ? 'powershell.exe' : 'python3', args, {
      timeout: 25000, windowsHide: true,
    });
    return JSON.parse(stdout);
  } catch {
    throw fail(422, '문항 번호를 자동으로 읽지 못했습니다.');
  } finally {
    await unlink(temp);
  }
}

async function importQuestions({ book, refs } = {}) {
  if (!bookIds.includes(book) || !Array.isArray(refs) || refs.length < 1 || refs.length > 20 ||
      !refs.every(ref => ref && /^[1-9]\d{0,2}$/.test(ref.page) && /^[1-9]\d{0,2}(?:-[1-9]\d?)?$/.test(ref.number))) {
    throw fail(400, '문제집과 1~20개의 페이지·문항 번호를 입력해 주세요.');
  }
  const source = readPdfSources()[book];
  const regions = source?.questionRegions;
  const keysForBook = questionKeys[book];
  const pages = new Map();
  const found = [];
  const missing = [];
  for (const { page, number } of refs) {
    const region = regions?.[page]?.[number];
    if (Array.isArray(region) && region.length === 4 && region.every(Number.isSafeInteger) &&
        region[0] >= 0 && region[1] >= 0 && region[2] > 0 && region[3] > 0) {
      const [x, y, width, height] = region.map(String);
      const bytes = await pdfPage(book, page, ['-x', x, '-y', y, '-W', width, '-H', height]);
      found.push({ book, page, number, text: '', image: jpeg(bytes), answer: null });
      continue;
    }
    if (!pages.has(page)) {
      try {
        pages.set(page, await scanPage(book, page));
      } catch (error) {
        if (error.status !== 400 && error.status !== 422) throw error;
        pages.set(page, { error: error.message });
      }
    }
    const scanned = pages.get(page);
    if (scanned.error) {
      missing.push({ page, number, reason: scanned.error });
      continue;
    }
    const { width, height, labels } = scanned;
    const matches = labels.filter(label => label.number === number);
    if (matches.length !== 1) {
      missing.push({ page, number });
      continue;
    }
    const label = matches[0];
    const next = labels.filter(item => item.column === label.column && item.y > label.y + .01)
      .sort((a, b) => a.y - b.y)[0];
    const x = Math.floor((label.x - .012) * width);
    const y = Math.floor((label.y - .008) * height);
    const fullWidth = book === '3' && !labels.some(item => item.column);
    const right = Math.floor((label.column ? .96 : fullWidth ? .72 : .496) * width);
    const bottom = Math.floor((next ? next.y - .004 : .927) * height);
    if (bottom - y < 20 || right - x < 20) {
      missing.push({ page, number });
      continue;
    }
    const bytes = await pdfPage(book, page, [
      '-x', String(x), '-y', String(y), '-W', String(right - x), '-H', String(bottom - y),
    ]);
    found.push({ book, page, number, text: '', image: jpeg(bytes), answer: null });
  }
  const withKey = question => ({ ...question, key: keysForBook?.[question.page]?.[question.number] ??
    source?.questionKeys?.[question.page]?.[question.number] });
  return { found: found.map(withKey), missing: missing.map(withKey) };
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20_000_000) throw fail(413, '시험 이미지의 전체 용량이 너무 큽니다.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw fail(400, '요청 형식을 확인해 주세요.');
  }
}

function validateExam(body) {
  if (typeof body?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
    throw fail(400, '시험 날짜를 입력해 주세요.');
  }
  const parsedDate = new Date(body.date);
  if (isNaN(parsedDate) || parsedDate.toISOString().slice(0, 10) !== body.date) {
    throw fail(400, '올바른 시험 날짜를 입력해 주세요.');
  }
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 100 || !Array.isArray(body.questions) ||
      body.questions.length < 1 || body.questions.length > 20) {
    throw fail(400, '시험 이름과 1~20개 문항을 입력해 주세요.');
  }
  const questions = body.questions.map((q, i) => {
    if (!q || !['book', 'page', 'number', 'text', 'image'].every(field => typeof q[field] === 'string') ||
        !bookIds.includes(q.book) || !q.page.trim() || !q.number.trim() ||
        (!q.text.trim() && !q.image) || q.text.length > 12000 ||
        (q.image && (q.image.length > 2_000_000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(q.image))) ||
        !(q.answer === null || validChoice(q.answer) || validShort(q.answer) ||
          (Array.isArray(q.answer) && q.answer.length >= 2 && q.answer.length <= 4 && validChoiceSet(q.answer, q.answer.length)))) {
      throw fail(400, `${i + 1}번 문항의 출처, 원문, 정답 또는 이미지 크기를 확인해 주세요.`);
    }
    const options = q.options;
    if (options !== undefined && (!validChoice(q.answer) || !Array.isArray(options) || options.length !== 5 ||
        !options.every(value => typeof value === 'string' && value.length <= 128 &&
          value.split(', ').every(part => /^-?\d+(?:\.\d+|\/[1-9]\d*)?$/.test(part))) ||
        new Set(options).size !== 5)) {
      throw fail(400, `${i + 1}번 문항의 숫자 보기 5개와 정답 위치를 확인해 주세요.`);
    }
    return { book: q.book, page: q.page.trim(), number: q.number.trim(), text: q.text, image: q.image, answer: q.answer,
      ...(options === undefined ? {} : { options, ...(q.optionKind === 'choice-set' ? { optionKind: q.optionKind } : {}) }) };
  });
  return { date: body.date, title, questions };
}

const host = process.env.HOST || (RAILWAY_ENVIRONMENT_ID ? '0.0.0.0' : '127.0.0.1');
const port = Number(process.env.PORT || 3847);
createServer(async (req, res) => {
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET' && path === '/health') return json(200, { status: 'ok' });
    if (req.method === 'GET' && path === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'self'",
      });
      return res.end(page);
    }
    const key = req.headers.authorization?.replace(/^Bearer /, '');
    const admin = matches(key, keys.admin);
    if (!admin && !matches(key, keys.student)) throw fail(401, '접속 코드를 확인해 주세요.');
    const pdf = /^\/api\/exams\/pdf\/([123])$/.exec(path);
    if (req.method === 'GET' && pdf) {
      if (!admin) throw fail(403, '관리자만 문제집을 열 수 있습니다.');
      const pageNumber = new URL(req.url, 'http://localhost').searchParams.get('page');
      return json(200, { image: jpeg(await pdfPage(pdf[1], pageNumber)) });
    }
    if (req.method === 'POST' && path === '/api/exams/pdf/import') {
      if (!admin) throw fail(403, '관리자만 문제집을 열 수 있습니다.');
      return json(200, await importQuestions((await readBody(req)) ?? {}));
    }
    if (req.method === 'GET' && path === '/api/exams') {
      return json(200, { role: admin ? 'admin' : 'student', exams: exams.all().map(({ id, date, title, questions }) => ({
        id, date, title, count: JSON.parse(questions).length,
      })) });
    }
    if (req.method === 'POST' && path === '/api/exams') {
      if (!admin) throw fail(403, '관리자만 시험을 만들 수 있습니다.');
      const { date, title, questions } = validateExam(await readBody(req));
      const id = randomUUID();
      insertExam.run(id, date, title, JSON.stringify(questions));
      return json(201, { id });
    }
    const route = /^\/api\/exams\/([\da-f-]+)(\/attempts)?$/.exec(path);
    const exam = route && examById.get(route[1]);
    if (!exam) throw fail(404, '시험을 찾을 수 없습니다.');
    const questions = JSON.parse(exam.questions);
    if (req.method === 'GET' && !route[2]) {
      return json(200, { ...exam, questions: admin ? questions : questions.map(({ text, image, answer, options, optionKind, page, number }) => ({
        text, image, options, optionKind, page, number,
        ...(Array.isArray(answer) ? { type: 'multi', selectionCount: answer.length }
          : { type: answer === null ? 'written' : typeof answer === 'string' ? 'short' : 'choice' }),
      })) });
    }
    if (req.method === 'GET' && route[2]) {
      if (!admin) throw fail(403, '관리자만 응시 내역을 볼 수 있습니다.');
      return json(200, attempts.all(exam.id).map(row => ({ ...row, answers: JSON.parse(row.answers) })));
    }
    if (req.method === 'POST' && route[2]) {
      if (admin) throw fail(403, '학생 코드로 접속해 주세요.');
      const { answers } = (await readBody(req)) ?? {};
      if (!Array.isArray(answers) || answers.length !== questions.length ||
          !answers.every((answer, i) => {
            const expected = questions[i].answer;
            if (expected === null || typeof expected === 'string') return validShort(answer);
            if (Array.isArray(expected)) return validChoiceSet(answer, expected.length);
            return validChoice(answer);
          })) {
        throw fail(400, '모든 문항의 답을 입력해 주세요.');
      }
      const manual = questions.some(q => q.answer === null);
      const correct = manual ? null : questions.filter((q, i) => isCorrect(answers[i], q.answer)).length;
      const score = manual ? -1 : Math.round(correct * 100 / questions.length);
      insertAttempt.run(randomUUID(), exam.id, new Date().toISOString(), JSON.stringify(answers), score);
      return json(201, { submitted: true });
    }
    throw fail(405, '지원하지 않는 요청입니다.');
  } catch (error) {
    if (!error.status) console.error(error);
    json(error.status || 500, { error: error.status ? error.message : '서버 오류가 발생했습니다.' });
  }
}).listen(port, host, () => {
  console.log(`Listening on ${host}:${port}`);
});

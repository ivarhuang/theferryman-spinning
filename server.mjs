import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'

const port = Number(process.env.PORT || 4173)
const publicOrigin = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN) : null
if (publicOrigin && (publicOrigin.protocol !== 'https:' || publicOrigin.origin !== process.env.PUBLIC_ORIGIN)) {
  throw new Error('PUBLIC_ORIGIN 必須是完整的 HTTPS origin，不含路徑或結尾斜線')
}
const frontendOrigin = process.env.FRONTEND_ORIGIN
if (frontendOrigin && (!publicOrigin || new URL(frontendOrigin).origin !== frontendOrigin ||
    !frontendOrigin.startsWith('https://'))) {
  throw new Error('跨站部署需要設定正式 HTTPS 的 PUBLIC_ORIGIN 及 FRONTEND_ORIGIN')
}
const host = publicOrigin ? process.env.BOOKING_BIND_HOST || '127.0.0.1' : '127.0.0.1'
if (!process.env.ADMIN_PASSWORD) throw new Error('請設定 ADMIN_PASSWORD')
if (publicOrigin && process.env.ADMIN_PASSWORD.length < 14) {
  throw new Error('公開模式需要至少 14 字元的管理密碼')
}
const secureCookie = publicOrigin ? '; Secure' : ''
const directory = process.env.BOOKING_DATA || 'data'
mkdirSync(directory, { recursive: true, mode: 0o700 })
const db = new DatabaseSync(directory + '/studio.sqlite')
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS classes (
    id INTEGER PRIMARY KEY, date TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,
    state TEXT NOT NULL, instructor TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS class_sequence (next_id INTEGER NOT NULL);
  INSERT INTO class_sequence
    SELECT COALESCE(MAX(classes.id),0)+1 FROM classes
    HAVING NOT EXISTS (SELECT 1 FROM class_sequence);
  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id),
    seat INTEGER NOT NULL CHECK(seat BETWEEN 1 AND 10),
    name TEXT NOT NULL, phone TEXT NOT NULL, created TEXT NOT NULL, cancelled TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS occupied ON bookings(class_id, seat) WHERE cancelled IS NULL;
`)
if (!db.prepare('PRAGMA table_info(classes)').all().some(column => column.name === 'instructor')) {
  db.exec("ALTER TABLE classes ADD COLUMN instructor TEXT NOT NULL DEFAULT ''")
}
const sessions = new Map()
const digest = value => createHash('sha256').update(value).digest()
const password = digest(process.env.ADMIN_PASSWORD)
const taipei = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit'
})
const now = () => taipei.format(new Date())
const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
const files = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css']
}
const send = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}
async function readBody(req) {
  if (req.headers['content-type'] !== 'application/json') fail(415, '請使用 JSON')
  let raw = ''
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 4096) fail(413, '資料過長')
  }
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '資料格式錯誤')
    return value
  } catch { fail(400, '資料格式錯誤') }
}
function identity(body) {
  const name = String(body.name ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ')
  const phone = String(body.phone ?? '').normalize('NFKC').replace(/[\s()-]/g, '')
    .replace(/^\+8869/, '09')
  if (!name || name.length > 60 || !/^09\d{8}$/.test(phone)) fail(400, '請填寫姓名及有效的台灣手機號碼')
  return { name, phone }
}
function course(id) {
  const row = db.prepare('SELECT * FROM classes WHERE id=?').get(id)
  if (!row) fail(404, '找不到課程')
  return row
}
function started(row) { return row.date + ' ' + row.start <= now() }

createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'")
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    const method = req.method
    if (method === 'GET' && path === '/admin') {
      res.writeHead(302, { Location: '/#admin' })
      return res.end()
    }
    if (method === 'GET' && Object.hasOwn(files, path)) {
      const [file, type] = files[path]
      res.setHeader('Content-Type', type + '; charset=utf-8')
      return res.end(await readFile(new URL('./docs/' + file, import.meta.url)))
    }
    if (!path.startsWith('/api/')) fail(404, '找不到頁面')
    const expectedOrigin = publicOrigin?.origin || 'http://' + req.headers.host
    const origin = req.headers.origin
    const fromFrontend = Boolean(frontendOrigin && origin === frontendOrigin)
    if (frontendOrigin) res.setHeader('Vary', 'Origin')
    if (fromFrontend) res.setHeader('Access-Control-Allow-Origin', frontendOrigin)
    if (method === 'OPTIONS') {
      if (!fromFrontend) fail(403, '請在本網站操作')
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, DELETE',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Max-Age': '600'
      })
      return res.end()
    }
    if (method !== 'GET' && (publicOrigin || origin) && origin !== expectedOrigin && !fromFrontend) {
      fail(403, '請在本網站操作')
    }
    const token = fromFrontend
      ? /^Bearer ([a-f\d]{64})$/.exec(req.headers.authorization || '')?.[1]
      : /(?:^|;\s*)admin_session=([a-f\d]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1]
    for (const [key, expiry] of sessions) if (expiry <= Date.now()) sessions.delete(key)
    const admin = sessions.has(token)

    if (path === '/api/login' && method === 'POST') {
      const body = await readBody(req)
      if (body.username !== 'admin' || !timingSafeEqual(digest(String(body.password ?? '')), password)) {
        fail(401, '帳號或密碼錯誤')
      }
      sessions.delete(token)
      const key = randomBytes(32).toString('hex')
      sessions.set(key, Date.now() + 8 * 3600000)
      if (fromFrontend) return send(res, 200, { token: key })
      res.setHeader('Set-Cookie', 'admin_session=' + key + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800' + secureCookie)
      return send(res, 200, { ok: true })
    }
    if (path.startsWith('/api/admin/') && !admin) fail(401, '請先登入')
    if (path === '/api/admin/logout' && method === 'POST') {
      sessions.delete(token)
      if (fromFrontend) return send(res, 200, { ok: true })
      res.setHeader('Set-Cookie', 'admin_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' + secureCookie)
      return send(res, 200, { ok: true })
    }
    if (method === 'GET' && ['/api/classes', '/api/admin/classes'].includes(path)) {
      const isAdmin = path.startsWith('/api/admin/')
      const rows = db.prepare('SELECT * FROM classes ORDER BY date, start, id').all()
      const bookings = db.prepare('SELECT * FROM bookings WHERE class_id=? ORDER BY seat, id')
      return send(res, 200, rows.filter(row => isAdmin || (!started(row) && row.state !== 'cancelled')).map(row => {
        const records = bookings.all(row.id)
        const occupied = records.filter(record => !record.cancelled).map(record => record.seat)
        return { ...row, occupied, started: started(row), ...(isAdmin ? { bookings: records } : {}) }
      }))
    }
    const classMatch = /^\/api\/admin\/classes(?:\/(\d+))?$/.exec(path)
    if (classMatch?.[1] && method === 'DELETE') {
      const body = await readBody(req)
      const id = Number(classMatch[1])
      db.exec('BEGIN IMMEDIATE')
      try {
        course(id)
        const active = db.prepare(
          'SELECT id FROM bookings WHERE class_id=? AND cancelled IS NULL ORDER BY id'
        ).all(id)
        const confirmation = digest(JSON.stringify(active)).toString('hex')
        if (active.length && body.confirmation !== confirmation) {
          db.exec('ROLLBACK')
          return send(res, 409, {
            error: '這堂課已有 ' + active.length + ' 筆訂位',
            count: active.length, confirmation
          })
        }
        db.prepare('DELETE FROM bookings WHERE class_id=?').run(id)
        db.prepare('DELETE FROM classes WHERE id=?').run(id)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return send(res, 200, { ok: true })
    }
    if (classMatch && method === 'POST') {
      const body = await readBody(req)
      const previous = classMatch[1] ? course(Number(classMatch[1])) : null
      const instructor = String(body.instructor ?? previous?.instructor ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ')
      if (instructor.length > 60) fail(400, '教練姓名最多 60 個字')
      const date = String(body.date ?? '')
      const start = String(body.start ?? '')
      const end = String(body.end ?? '')
      const state = String(body.state ?? '')
      const calendar = new Date(date + 'T00:00:00Z')
      const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+calendar) ||
          calendar.toISOString().slice(0, 10) !== date || !time.test(start) || !time.test(end) ||
          start >= end || !['open', 'closed', 'cancelled'].includes(state)) fail(400, '請確認日期、時段與課程狀態')
      if (previous) {
        db.prepare('UPDATE classes SET date=?, start=?, end=?, state=?, instructor=? WHERE id=?')
          .run(date, start, end, state, instructor, previous.id)
        return send(res, 200, { id: previous.id })
      }
      db.exec('BEGIN IMMEDIATE')
      let id
      try {
        id = db.prepare('UPDATE class_sequence SET next_id=next_id+1 RETURNING next_id-1 AS id').get().id
        db.prepare('INSERT INTO classes(id,date,start,end,state,instructor) VALUES(?,?,?,?,?,?)')
          .run(id, date, start, end, state, instructor)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return send(res, 201, { id })
    }
    const cancellation = /^\/api\/classes\/(\d+)\/cancel$/.exec(path)
    if (cancellation && method === 'POST') {
      const body = await readBody(req)
      const row = course(Number(cancellation[1]))
      if (started(row) || row.state === 'cancelled') fail(409, '本堂課已停止接受線上取消')
      const { name, phone } = identity(body)
      const matches = db.prepare(
        'SELECT id, seat FROM bookings WHERE class_id=? AND name=? AND phone=? AND cancelled IS NULL ORDER BY seat'
      ).all(row.id, name, phone)
      if (!matches.length) fail(404, '找不到符合資料的有效訂位')
      if (matches.length > 1) return send(res, 200, { seats: matches.map(match => match.seat) })
      db.prepare('UPDATE bookings SET cancelled=? WHERE id=?').run(new Date().toISOString(), matches[0].id)
      return send(res, 200, { seat: matches[0].seat })
    }
    const booking = /^\/api\/(admin\/)?classes\/(\d+)\/seats\/(10|[1-9])\/(book|cancel)$/.exec(path)
    if (booking && method === 'POST') {
      const [, staff, classId, seatText, action] = booking
      const body = await readBody(req)
      const seat = Number(seatText)
      const row = course(Number(classId))
      if (action === 'book') {
        if (started(row) || row.state === 'cancelled' || (!staff && row.state !== 'open')) fail(409, '本堂課已停止訂位')
        const { name, phone } = identity(body)
        const result = db.prepare(
          'INSERT OR IGNORE INTO bookings(class_id,seat,name,phone,created) VALUES(?,?,?,?,?)'
        ).run(row.id, seat, name, phone, new Date().toISOString())
        if (!result.changes) fail(409, '這個車位已被預約，請選其他車位')
        return send(res, 201, { ok: true })
      }
      if (!staff && (started(row) || row.state === 'cancelled')) fail(409, '本堂課已停止接受線上取消')
      const who = staff ? null : identity(body)
      const cancelled = new Date().toISOString()
      const result = who
        ? db.prepare('UPDATE bookings SET cancelled=? WHERE class_id=? AND seat=? AND cancelled IS NULL AND name=? AND phone=?').run(cancelled, row.id, seat, who.name, who.phone)
        : db.prepare('UPDATE bookings SET cancelled=? WHERE class_id=? AND seat=? AND cancelled IS NULL').run(cancelled, row.id, seat)
      if (!result.changes) fail(404, '找不到符合資料的有效訂位')
      return send(res, 200, { ok: true })
    }
    fail(404, '找不到功能')
  } catch (error) {
    if (!error.status) console.error(error)
    if (!res.headersSent) send(res, error.status || 500, { error: error.status ? error.message : '系統暫時無法完成操作' })
  }
}).listen(port, host, () => console.log('THE FERRYMAN http://' + host + ':' + port))

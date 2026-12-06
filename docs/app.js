const root = document.querySelector('#app')
const notice = document.querySelector('#notice')
const title = document.querySelector('#page-title')
const modeLink = document.querySelector('#mode-link')
let admin
let routeVersion = 0
const num = seat => String(seat).padStart(2, '0')
const dates = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeZone: 'Asia/Taipei' })
const timestamp = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei' })
const taipeiDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', dateStyle: 'short' })
const supabaseUrl = document.querySelector('meta[name="supabase-url"]').content.replace(/\/$/, '')
const supabaseKey = document.querySelector('meta[name="supabase-key"]').content
const session = JSON.parse(sessionStorage.getItem('admin_session') || 'null')
let adminToken = session && session.expires > Date.now() ? session.token : ''
const choices = new Map()
const feedback = new Map()
let editing = null
let rendered = ''
const el = (tag, label, className) => {
  const node = document.createElement(tag)
  if (label) node.textContent = label
  if (className) node.className = className
  return node
}
function button(label, action, className) {
  const node = el('button', label, className)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}
function form(fields, label, action) {
  const node = el('form')
  for (const [name, text, type, value] of fields) {
    const wrapper = el('label', text)
    const field = el(type === 'select' ? 'select' : 'input')
    field.name = name
    if (type === 'select') {
      for (const [key, title] of [['open','開放訂位'],['closed','關閉訂位'],['cancelled','取消課程']]) {
        const option = el('option', title)
        option.value = key
        field.append(option)
      }
    } else {
      field.type = type
      field.required = name !== 'instructor'
      field.maxLength = ['name', 'instructor'].includes(name) ? 60 : 100
    }
    field.value = value ?? ''
    wrapper.append(field)
    node.append(wrapper)
  }
  const submit = el('button', label, 'primary')
  node.append(submit)
  node.addEventListener('submit', async event => {
    event.preventDefault()
    submit.disabled = true
    try { await action(Object.fromEntries(new FormData(node))) }
    catch (error) { notice.textContent = error.message }
    finally { submit.disabled = false }
  })
  return node
}
async function call(url, payload, token) {
  let response
  try {
    response = await fetch(supabaseUrl + url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: supabaseKey, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(payload),
      credentials: 'omit'
    })
  } catch { throw Object.assign(new Error('無法連線，請稍後再試'), { status: 0 }) }
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw Object.assign(new Error(body.message || body.error_description || body.msg || '系統暫時無法完成操作'),
      { status: response.status, body })
  }
  return body
}
async function rpc(name, args = {}) {
  const staff = name.startsWith('admin_')
  if (staff && !adminToken) throw Object.assign(new Error('請先登入'), { status: 401 })
  try { return await call('/rest/v1/rpc/' + name, args, staff ? adminToken : '') }
  catch (error) {
    if (staff && error.status === 401) {
      adminToken = ''
      sessionStorage.removeItem('admin_session')
      error.message = '登入已失效或這個帳號不是管理員（' + error.message + '）'
    }
    throw error
  }
}
async function signIn({ email, password }) {
  try {
    const body = await call('/auth/v1/token?grant_type=password', { email: email.trim(), password })
    adminToken = body.access_token
    sessionStorage.setItem('admin_session', JSON.stringify({ token: adminToken, expires: Date.now() + body.expires_in * 1000 - 60000 }))
  } catch (error) {
    throw error.status === 400 ? new Error('帳號或密碼錯誤') : error
  }
}
function logout() {
  adminToken = ''
  sessionStorage.removeItem('admin_session')
}
function status(row) {
  if (row.state === 'cancelled') return '已取消'
  if (row.started) return '已開始'
  if (row.state !== 'open') return '關閉訂位'
  return row.occupied.length === 10 ? '客滿' : '開放訂位'
}
const bike = '<svg viewBox="0 0 32 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="17" r="5"/><circle cx="23" cy="17" r="5"/><path d="m8 17 5-10 6 10H8m11 0 5-12h4M11 7h5M22 5h2"/><path d="M3 23h25"/></svg>'
const identity = [['name','姓名','text'],['phone','手機號碼','tel']]
function roster(row) {
  const section = el('section', '', 'roster')
  section.dataset.roster = row.id
  section.append(el('h4', '即時訂位名單'))
  const active = row.bookings.filter(record => !record.cancelled)
  if (!active.length) section.append(el('p', '目前沒有訂位。', 'meta'))
  else {
    const list = el('ul')
    for (const record of active) {
      const item = el('li')
      item.append(el('strong', num(record.seat) + ' 號 · ' + record.name),
        el('span', record.phone + ' · ' + timestamp.format(new Date(record.created)), 'meta'))
      list.append(item)
    }
    section.append(list)
  }
  return section
}
async function deleteCourse(row) {
  let confirmation = null
  while (true) {
    try {
      const result = await rpc('admin_delete_class', { p_id: row.id, p_confirmation: confirmation })
      if (result.needs_confirmation) {
        if (!confirm('這堂課已有 ' + result.count + ' 筆訂位。確定要刪除整堂課及其所有訂位紀錄？')) return
        confirmation = result.confirmation
        continue
      }
      if (editing?.id === row.id) editing = null
      choices.delete(row.id)
      feedback.delete(row.id)
      notice.textContent = '課程已刪除'
      await refresh(true)
      return
    } catch (error) {
      notice.textContent = error.message
      return
    }
  }
}
const saveClass = (row, change) => rpc('admin_save_class', {
  p_id: row.id ?? null, p_date: row.date, p_start: row.start, p_end: row.end,
  p_state: row.state, p_instructor: row.instructor ?? '', ...Object.fromEntries(Object.entries(change).map(([k, v]) => ['p_' + k, v]))
})
function card(row) {
  const panel = el('article', '', 'panel')
  panel.append(el('h3', dates.format(new Date(row.date + 'T00:00:00+08:00'))),
    el('p', row.start + '–' + row.end + ' · ' + status(row) + ' · 已訂 ' + row.occupied.length + '／剩餘 ' + (10 - row.occupied.length), 'meta'))
  if (row.instructor) panel.append(el('p', '教練 ' + row.instructor, 'meta'))
  const map = el('div', '', 'rows')
  map.append(el('p', row.instructor ? '教練 · ' + row.instructor : 'INSTRUCTOR · 教練'))
  const selection = el('div')
  const message = el('p', feedback.get(row.id), 'feedback')
  message.setAttribute('role', 'status')
  const reserve = async (seat, kind, data) => {
    try {
      if (kind === 'book') {
        await rpc(admin ? 'admin_book_seat' : 'book_seat', { p_class: row.id, p_seat: seat, p_name: data.name, p_phone: data.phone })
      } else if (admin) await rpc('admin_cancel_seat', { p_class: row.id, p_seat: seat })
      else await rpc('cancel_seat', { p_class: row.id, p_seat: seat, p_name: data.name, p_phone: data.phone })
      feedback.set(row.id, (kind === 'book' ? '訂位成功' : '已取消訂位') +
        ' · ' + row.date + ' ' + row.start + ' · ' + num(seat) + ' 號車')
      choices.delete(row.id)
      await refresh(true)
    } catch (error) {
      feedback.set(row.id, error.message)
      if (error.status === 409) await refresh(true)
      else message.textContent = error.message
    }
  }
  function select(seat) {
    choices.set(row.id, seat)
    for (const item of map.querySelectorAll('button')) {
      const active = Number(item.dataset.seat) === seat
      item.classList.toggle('selected', active)
      item.setAttribute('aria-pressed', String(active))
    }
    selection.replaceChildren()
    const booking = row.bookings?.find(item => item.seat === seat && !item.cancelled)
    if (booking) {
      selection.append(el('p', num(seat) + ' 號 · ' + booking.name + ' · ' + booking.phone + ' · ' + timestamp.format(new Date(booking.created))),
        button('取消此訂位', () => {
          if (confirm('確定取消 ' + num(seat) + ' 號車的訂位？')) void reserve(seat, 'cancel', {})
        }))
    } else if (!row.occupied.includes(seat) && !row.started && row.state !== 'cancelled' && (admin || row.state === 'open')) {
      selection.append(form(identity, '確認訂位 · ' + num(seat) + ' 號車', data => reserve(seat, 'book', data)))
    }
  }
  for (const seats of [[1,2,3,4],[5,6,7],[8,9,10]]) {
    const line = el('div', '', 'row')
    for (const seat of seats) {
      const taken = row.occupied.includes(seat)
      const node = button('', () => select(seat), 'seat' + (taken ? ' taken' : ''))
      node.innerHTML = bike + num(seat)
      node.dataset.seat = seat
      node.disabled = !admin && (taken || row.state !== 'open' || row.started)
      node.setAttribute('aria-label', num(seat) + ' 號車，' + (taken ? '已預約' : '空位'))
      node.setAttribute('aria-pressed', 'false')
      line.append(node)
    }
    map.append(line)
  }
  panel.append(map, el('p', '淺色 可選　深灰 已預約　暖橘 已選', 'legend'), message, selection)
  if (choices.has(row.id)) select(choices.get(row.id))
  if (!admin && row.occupied.length) {
    const cancel = el('details')
    const buttons = el('div', '', 'actions')
    cancel.append(el('summary', '取消我的訂位'), form(identity, '取消訂位', async data => {
      buttons.replaceChildren()
      message.textContent = ''
      try {
        const result = await rpc('cancel_by_identity', { p_class: row.id, p_name: data.name, p_phone: data.phone })
        if (result.seats) {
          buttons.append(el('p', '你有多筆訂位，請選擇要取消的車位。'))
          for (const seat of result.seats) buttons.append(button(num(seat) + ' 號車', () => reserve(seat, 'cancel', data)))
          return
        }
        feedback.set(row.id, '已取消訂位 · ' + row.date + ' ' + row.start + ' · ' + num(result.seat) + ' 號車')
        choices.delete(row.id)
        await refresh(true)
      } catch (error) { message.textContent = error.message }
    }), buttons)
    panel.append(cancel)
  }
  if (admin) {
    const actions = el('div', '', 'actions')
    actions.append(button('修改課程', () => { editing = row; void refresh(true) }),
      button('複製課程', () => { editing = { ...row, id: undefined, state: 'closed' }; void refresh(true) }))
    if (row.state !== 'cancelled') actions.append(button(row.state === 'open' ? '關閉訂位' : '開放訂位', async () => {
      try {
        await saveClass(row, { state: row.state === 'open' ? 'closed' : 'open' })
        await refresh(true)
      } catch (error) { notice.textContent = error.message }
    }))
    actions.append(button('刪除整堂課', () => void deleteCourse(row), 'danger'))
    panel.append(roster(row), actions)
    if (row.bookings.some(record => record.cancelled)) {
      const history = el('details')
      history.append(el('summary', '已取消的訂位紀錄'))
      const list = el('ul')
      for (const record of row.bookings.filter(item => item.cancelled)) {
        list.append(el('li', num(record.seat) + ' 號 · ' + record.name + ' · ' + record.phone +
          ' · 訂位 ' + timestamp.format(new Date(record.created)) + ' · 取消 ' + timestamp.format(new Date(record.cancelled))))
      }
      history.append(list)
      panel.append(history)
    }
  }
  return panel
}
async function refresh(force = false) {
  if (!supabaseUrl || !supabaseKey) {
    if (!force) return
    const panel = el('section', '', 'panel')
    panel.append(el('h2', admin ? '管理後台尚未開放' : '線上訂位尚未開放'),
      el('p', '正式開放後，可在這裡操作。', 'meta'))
    root.replaceChildren(panel)
    return
  }
  const version = routeVersion
  try {
    const rows = await rpc(admin ? 'admin_list_classes' : 'list_classes')
    if (version !== routeVersion) return
    const signature = JSON.stringify(rows)
    if (!force && signature === rendered) return
    if (!force && (root.querySelector('form:focus-within') || root.querySelector('details[open]'))) {
      if (admin) for (const row of rows) root.querySelector('[data-roster="' + row.id + '"]')?.replaceWith(roster(row))
      return
    }
    rendered = signature
    root.replaceChildren()
    if (admin) {
      const today = taipeiDate.format(new Date())
      const summary = el('section', '', 'panel')
      summary.append(el('h2', '課程總覽'),
        el('p', '今日 ' + rows.filter(row => row.date === today && row.state !== 'cancelled').length +
          ' · 即將開始 ' + rows.filter(row => !row.started && row.state !== 'cancelled').length +
          ' · 開放 ' + rows.filter(row => status(row) === '開放訂位').length +
          ' · 客滿 ' + rows.filter(row => status(row) === '客滿').length))
      const logoutButton = button('登出', () => {
        logout()
        editing = null
        void refresh(true)
      })
      summary.append(logoutButton)
      root.append(summary)
      const editor = el('section', '', 'panel')
      const row = editing || { date: today, start: '15:00', end: '16:00', state: 'closed' }
      editor.append(el('h2', row.id ? '修改課程' : editing ? '複製課程' : '新增課程'),
        form([['date','課程日期','date',row.date],['start','開始時間','time',row.start],
          ['end','結束時間','time',row.end],['instructor','教練姓名','text',row.instructor],['state','課程狀態','select',row.state]], '儲存課程', async data => {
          await saveClass(row, { date: data.date, start: data.start, end: data.end, state: data.state, instructor: data.instructor })
          editing = null
          notice.textContent = '課程已儲存'
          await refresh(true)
        }))
      if (editing) editor.append(button('取消編輯', () => { editing = null; void refresh(true) }))
      root.append(editor)
    }
    if (!rows.length) root.append(el('p', '目前沒有可顯示的課程。'))
    const grid = el('section', '', 'grid')
    for (const row of rows) grid.append(card(row))
    root.append(grid)
  } catch (error) {
    if (version !== routeVersion) return
    if (admin && error.status === 401) {
      if (!force && root.querySelector('#login')) return
      const login = el('section', '', 'panel')
      login.id = 'login'
      login.append(el('h2', '管理者登入'), form(
        [['email','電子郵件','email'],['password','密碼','password']], '登入',
        async data => {
          await signIn(data)
          notice.textContent = '登入成功，讀取中…'
          await refresh(true)
          if (!adminToken) notice.textContent = '登入成功，但這個帳號還不是管理員：請在 Supabase 執行 insert into public.admins 加入此 email'
          else notice.textContent = ''
        }))
      root.replaceChildren(login)
    } else notice.textContent = error.message || '無法連線'
    if (admin && error.status === 401 && force && !root.querySelector('#login')) notice.textContent = error.message
  }
}
function showRoute() {
  routeVersion++
  admin = location.hash === '#admin'
  title.textContent = admin ? '課程管理' : '飛輪訂位'
  document.title = 'THE FERRYMAN · ' + title.textContent
  modeLink.href = admin ? '#booking' : '#admin'
  modeLink.textContent = admin ? '返回訂位' : '管理者'
  choices.clear()
  feedback.clear()
  editing = null
  rendered = ''
  root.replaceChildren()
  notice.textContent = ''
  void refresh(true)
}
window.addEventListener('hashchange', showRoute)
showRoute()
setInterval(() => void refresh(), 5000)

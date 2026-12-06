const root = document.querySelector('#app')
const notice = document.querySelector('#notice')
const title = document.querySelector('#page-title')
const modeLink = document.querySelector('#mode-link')
let admin
let endpoint
let routeVersion = 0
const num = seat => String(seat).padStart(2, '0')
const dates = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeZone: 'Asia/Taipei' })
const timestamp = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Taipei' })
const taipeiDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', dateStyle: 'short' })
const githubPages = location.hostname.endsWith('.github.io')
const apiOrigin = githubPages ? document.querySelector('meta[name="booking-api-origin"]').content : ''
let adminToken = ''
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
async function api(path, data, method = 'POST') {
  const headers = {}
  if (data !== undefined) headers['Content-Type'] = 'application/json'
  if (apiOrigin && adminToken && path.startsWith('/api/admin/')) {
    headers.Authorization = 'Bearer ' + adminToken
  }
  const response = await fetch(apiOrigin + path, {
    method: data === undefined ? 'GET' : method,
    headers,
    body: data === undefined ? undefined : JSON.stringify(data),
    credentials: apiOrigin ? 'omit' : 'same-origin'
  })
  const body = await response.json()
  if (!response.ok) {
    if (response.status === 401 && path.startsWith('/api/admin/')) adminToken = ''
    throw Object.assign(new Error(body.error), { status: response.status, body })
  }
  if (path === '/api/login' && apiOrigin) adminToken = body.token
  if (path === '/api/admin/logout') adminToken = ''
  return body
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
  const path = endpoint + '/' + row.id
  let confirmation
  while (true) {
    try {
      await api(path, { confirmation }, 'DELETE')
      if (editing?.id === row.id) editing = null
      choices.delete(row.id)
      feedback.delete(row.id)
      notice.textContent = '課程已刪除'
      await refresh(true)
      return
    } catch (error) {
      if (error.status !== 409 || !error.body.confirmation) {
        notice.textContent = error.message
        return
      }
      if (!confirm(error.message + '。確定要刪除整堂課及其所有訂位紀錄？')) return
      confirmation = error.body.confirmation
    }
  }
}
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
      await api(endpoint + '/' + row.id + '/seats/' + seat + '/' + kind, data)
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
        const result = await api(endpoint + '/' + row.id + '/cancel', data)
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
        await api(endpoint + '/' + row.id, { ...row, state: row.state === 'open' ? 'closed' : 'open' })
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
  if (githubPages && !apiOrigin) {
    if (!force) return
    const panel = el('section', '', 'panel')
    if (admin) {
      panel.append(el('h2', '管理者登入'),
        el('p', '公開頁尚未連接訂位伺服器。目前請在執行訂位系統的 Mac 開啟管理後台。', 'meta'))
      const local = el('a', '開啟這台 Mac 的管理後台')
      local.href = 'http://127.0.0.1:4173/#admin'
      panel.append(local)
    } else {
      panel.append(el('h2', '線上訂位尚未開放'),
        el('p', '正式訂位開放後，可在這裡查看課程和選擇車位。', 'meta'))
    }
    root.replaceChildren(panel)
    return
  }
  const version = routeVersion
  try {
    const rows = await api(endpoint)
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
      const logout = button('登出', async () => {
        try { await api('/api/admin/logout', {}); editing = null; await refresh(true) }
        catch (error) { notice.textContent = error.message }
      })
      summary.append(logout)
      root.append(summary)
      const editor = el('section', '', 'panel')
      const row = editing || { date: today, start: '15:00', end: '16:00', state: 'closed' }
      editor.append(el('h2', row.id ? '修改課程' : editing ? '複製課程' : '新增課程'),
        form([['date','課程日期','date',row.date],['start','開始時間','time',row.start],
          ['end','結束時間','time',row.end],['instructor','教練姓名','text',row.instructor],['state','課程狀態','select',row.state]], '儲存課程', async data => {
          await api(endpoint + (row.id ? '/' + row.id : ''), data)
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
        [['username','帳號','text'],['password','密碼','password']], '登入',
        async data => { await api('/api/login', data); notice.textContent = ''; await refresh(true) }))
      root.replaceChildren(login)
    } else notice.textContent = error.message || '無法連線'
  }
}
function showRoute() {
  routeVersion++
  admin = location.hash === '#admin'
  endpoint = (admin ? '/api/admin' : '/api') + '/classes'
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

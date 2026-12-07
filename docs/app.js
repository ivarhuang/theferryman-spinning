import { createSmoke } from './smoke.js?v=7'
const root = document.querySelector('#app')
const notice = document.querySelector('#notice')
const title = document.querySelector('#page-title')
const modeLink = document.querySelector('#mode-link')
let admin
let route = 'home'
let selected = null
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
const monthName = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', month: 'long' })
const weekdayName = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', weekday: 'long' })
const revealed = new Set()
let observer
function courseList(rows) {
  const wrap = el('section', '', 'rides')
  const intro = el('header', '', 'ride-intro')
  const line = el('h1', '', 'mask')
  line.append(el('span', 'Find Your Ride.'))
  intro.append(el('p', '/ THE NEXT RIDE', 'next'), line, el('p', '課程訂位', 'zh'))
  wrap.append(intro)
  observer?.disconnect()
  observer = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      entry.target.classList.add('in')
      revealed.add(Number(entry.target.dataset.id))
      observer.unobserve(entry.target)
    }
  }, { threshold: .25 }) : null
  for (const row of rows) {
    const day = new Date(row.date + 'T00:00:00+08:00')
    const left = 10 - row.occupied.length
    const full = left <= 0
    const open = row.state === 'open' && !full
    const ride = el('article', '', 'ride' + (revealed.has(row.id) || !observer ? ' in still' : ''))
    ride.dataset.id = row.id
    const when = el('div', '', 'when')
    const number = el('p', '', 'day')
    number.append(el('span', String(Number(row.date.slice(8)))))
    when.append(el('p', monthName.format(day).toUpperCase(), 'month'), number,
      el('p', weekdayName.format(day).toUpperCase() + ' / ' + row.date.slice(0, 4), 'dow'))
    const what = el('div', '', 'what')
    what.append(el('p', 'UPCOMING SESSION', 'k'), el('h2', 'INDOOR CYCLING'),
      el('p', row.start + ' - ' + row.end, 'time'))
    if (row.instructor) what.append(el('p', 'COACH / ' + row.instructor.toUpperCase(), 'coach'))
    const seats = el('div', '', 'seats')
    const bar = el('div', '', 'bar')
    for (let i = 0; i < 10; i++) bar.append(el('i', '', i < left ? 'free' : ''))
    seats.append(bar, el('p', full ? '已額滿' : row.state === 'open' ? left + ' / 10　車位可預約' : '暫停訂位'))
    what.append(seats)
    const action = button(open ? '立即預約' : full ? '客滿（停用）' : '暫停訂位', () => {
      selected = row.id
      syncView()
      window.scrollTo(0, 0)
      void refresh(true)
    }, 'reserve')
    action.disabled = !open
    what.append(action)
    ride.append(when, el('span', '', 'rule'), what)
    wrap.append(ride)
    observer?.observe(ride)
  }
  return wrap
}
const smokeCanvas = document.querySelector('#smoke')
let smoke = null
let smokeFailed = false
function syncView() {
  const list = route === 'booking' && selected == null
  const stage = route === 'booking' && selected != null
  document.body.classList.toggle('booking-list', list)
  document.body.classList.toggle('booking-seat', stage)
  const on = list || stage
  if (on && !smoke && !smokeFailed) {
    smoke = createSmoke(smokeCanvas, () => { smokeFailed = true; document.body.classList.add('no-webgl') })
    if (!smoke) smokeFailed = true
  }
  smokeCanvas.hidden = !on || smokeFailed
  smoke?.setDensity(stage ? .5 : 1)       // 選位頁煙霧濃度較低
  if (on && smoke) smoke.start()
  else smoke?.stop()
}
document.addEventListener('visibilitychange', () => { if (document.hidden) smoke?.stop(); else syncView() })
window.addEventListener('resize', () => { if (smoke && matchMedia('(prefers-reduced-motion: reduce)').matches) smoke.draw() })
function makeReserve(row, message) {
  return async (seat, kind, data) => {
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
}
function cancelDetails(row, message, reserve) {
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
  return cancel
}
const bikeSvg = '<svg viewBox="0 0 60 120" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8h48M8 8v11M52 8v11"/><rect x="21" y="12" width="18" height="12" rx="3"/><path d="M30 24v12"/><rect x="22" y="36" width="16" height="46" rx="8"/><rect x="26" y="45" width="8" height="18" rx="4"/><path d="M6 67h48"/><rect x="2" y="62" width="11" height="10" rx="2"/><rect x="47" y="62" width="11" height="10" rx="2"/><path d="M30 82v6"/><rect x="20" y="88" width="20" height="22" rx="8"/><path d="M14 116h32"/></svg>'
const chevron = dir => '<svg viewBox="0 0 16 8" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="' + (dir === 'up' ? 'M2 7l6-5 6 5' : 'M2 1l6 5 6-5') + '"/></svg>'
const stepNext = new Set()
const monthShort = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', month: 'short' })
function seatStage(row) {
  const day = new Date(row.date + 'T00:00:00+08:00')
  const left = 10 - row.occupied.length
  const canBook = !row.started && row.state === 'open'
  if (choices.has(row.id) && (row.occupied.includes(choices.get(row.id)) || !canBook)) {
    choices.delete(row.id)
    stepNext.delete(row.id)
    if (!feedback.get(row.id)) feedback.set(row.id, '這個車位剛剛已被預約，請選擇其他車位')
  }
  const stage = el('section', '', 'seat-stage')
  const info = el('div', '', 'seat-info')
  const heading = el('h1', '', 'mask')
  heading.append(el('span', 'Choose Your Ride.'))
  const when = el('p', '', 'seat-date')
  when.append(el('span', String(Number(row.date.slice(8))) + ' ' + monthShort.format(day).toUpperCase() + '.'))
  info.append(button('← 返回課程列表', () => { selected = null; revealed.clear(); stepNext.delete(row.id); syncView(); void refresh(true) }, 'back'),
    heading, el('p', '選擇你的專屬車位', 'zh'), when,
    el('p', weekdayName.format(day).toUpperCase() + ' / ' + row.date.slice(0, 4), 'dow'),
    el('h2', 'INDOOR CYCLING'), el('p', row.start + ' - ' + row.end, 'time'))
  if (row.instructor) info.append(el('p', 'COACH / ' + row.instructor.toUpperCase(), 'coach'))
  info.append(el('p', left + ' / 10 BIKES', 'bikes'))
  const studio = el('div', '', 'studio')
  const coach = el('div', '', 'stage')
  coach.append(el('p', row.instructor ? 'INSTRUCTOR / ' + row.instructor.toUpperCase() : 'INSTRUCTOR', 'coach-label'))
  const coachBike = el('div', '', 'coach-bike')
  coachBike.innerHTML = bikeSvg
  const light = el('div', '', 'beams')
  light.innerHTML = '<svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><path d="M50 0L8 40M50 0L92 40M50 0L30 40M50 0L70 40" stroke="currentColor" stroke-width="1" vector-effect="non-scaling-stroke" opacity=".38"/><path d="M0 39.5H100" stroke="currentColor" stroke-width="1.4" vector-effect="non-scaling-stroke"/></svg>'
  const down = el('span', '', 'coach-dir')
  down.innerHTML = chevron('down')
  coach.append(coachBike, down, light)
  const layout = el('div', '', 'bike-rows')
  const readout = el('p', '', 'pick')
  const next = button('下一步', () => {
    if (!choices.has(row.id)) return
    stepNext.add(row.id)
    void refresh(true)
  }, 'primary next')
  const message = el('p', feedback.get(row.id), 'feedback')
  message.setAttribute('role', 'status')
  const reserve = makeReserve(row, message)
  const sync = () => {
    const seat = choices.get(row.id)
    for (const item of layout.querySelectorAll('.bike')) {
      const active = Number(item.dataset.seat) === seat
      item.classList.toggle('selected', active)
      item.setAttribute('aria-pressed', String(active))
    }
    readout.textContent = seat ? 'BIKE ' + num(seat) : '尚未選擇車位'
    readout.classList.toggle('empty', !seat)
    next.disabled = !seat
  }
  for (const seats of [[1,2,3,4],[5,6,7],[8,9,10]]) {
    const line = el('div', '', 'bike-row')
    for (const seat of seats) {
      const taken = row.occupied.includes(seat)
      const node = el('button', '', 'bike' + (taken ? ' taken' : ''))
      node.type = 'button'
      node.dataset.seat = seat
      node.disabled = taken || !canBook
      node.setAttribute('aria-label', num(seat) + ' 號車，' + (taken ? '已預約' : '空位'))
      node.setAttribute('aria-pressed', 'false')
      node.innerHTML = '<i class="dir">' + chevron('up') + '</i><span class="bike-art">' + bikeSvg + '</span><b>' + num(seat) + '</b>'
      node.addEventListener('click', () => {
        choices.set(row.id, seat)
        stepNext.delete(row.id)
        sync()
        checkout.replaceChildren()
      })
      line.append(node)
    }
    layout.append(line)
  }
  const checkout = el('div', '', 'checkout')
  const bar = el('div', '', 'pick-bar')
  bar.append(readout, next)
  studio.append(coach, layout, bar, message, checkout)
  sync()
  const picked = choices.get(row.id)
  if (picked && stepNext.has(row.id)) {
    checkout.append(el('h3', 'BIKE ' + num(picked) + ' · 填寫資料確認訂位'),
      form(identity, '確認訂位 · ' + num(picked) + ' 號車', data => reserve(picked, 'book', data)))
  }
  stage.append(info, el('span', '', 'rule'), studio)
  if (row.occupied.length) stage.append(cancelDetails(row, message, reserve))
  return stage
}
function card(row) {
  const panel = el('article', '', 'panel')
  panel.append(el('h3', dates.format(new Date(row.date + 'T00:00:00+08:00'))),
    el('p', row.start + '–' + row.end + ' · ' + status(row) + ' · 已訂 ' + row.occupied.length + '／剩餘 ' + (10 - row.occupied.length), 'meta'))
  if (row.instructor) panel.append(el('p', '教練 ' + row.instructor, 'meta'))
  const map = el('div', '', 'rows')
  map.append(el('p', row.instructor ? 'INSTRUCTOR · ' + row.instructor : 'INSTRUCTOR'))
  const selection = el('div')
  const message = el('p', feedback.get(row.id), 'feedback')
  message.setAttribute('role', 'status')
  const reserve = makeReserve(row, message)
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
      node.textContent = num(seat)
      node.dataset.seat = seat
      node.disabled = !admin && (taken || row.state !== 'open' || row.started)
      node.setAttribute('aria-label', num(seat) + ' 號車，' + (taken ? '已預約' : '空位'))
      node.setAttribute('aria-pressed', 'false')
      line.append(node)
    }
    map.append(line)
  }
  panel.append(map, el('p', '白框 可預約　深灰 已預約　紅色 已選擇', 'legend'), message, selection)
  if (choices.has(row.id)) select(choices.get(row.id))
  if (!admin && row.occupied.length) panel.append(cancelDetails(row, message, reserve))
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
  if (route === 'home') return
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
    if (admin) {
      const grid = el('section', '', 'grid')
      for (const row of rows) grid.append(card(row))
      root.append(grid)
    } else {
      const row = rows.find(item => item.id === selected)
      if (!row && selected != null) { selected = null; syncView() }
      if (row) {
        root.append(seatStage(row))
      } else if (rows.length) root.append(courseList(rows))
    }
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
  route = location.hash === '#admin' ? 'admin' : location.hash === '#booking' ? 'booking' : 'home'
  admin = route === 'admin'
  document.body.className = 'route-' + route
  if (route === 'home') {
    document.title = 'THE FERRYMAN · 飛輪訂位'
    modeLink.href = '#admin'
    modeLink.textContent = '管理者'
  } else {
    title.textContent = ''
    title.append(admin ? '課程管理' : '課程訂位')
    if (!admin) title.append(el('small', 'FIND YOUR RIDE.'))
    document.title = 'THE FERRYMAN · ' + (admin ? '課程管理' : '課程訂位')
    modeLink.href = '#home'
    modeLink.textContent = '返回首頁'
  }
  window.scrollTo(0, 0)
  choices.clear()
  feedback.clear()
  editing = null
  selected = null
  revealed.clear()
  syncView()
  rendered = ''
  root.replaceChildren()
  notice.textContent = ''
  void refresh(true)
}
window.addEventListener('hashchange', showRoute)
showRoute()
setInterval(() => void refresh(), 5000)

'use strict'
const $ = selector => document.querySelector(selector)
const params = new URLSearchParams(location.search)
const base = location.pathname.includes('/rooms/') ? '../' : ''
const roomId = Number(location.pathname.match(/room(\d+)\.html/)?.[1] || params.get('room'))
const hours = Array.from({length: 9}, (_, i) => i + 9)
const clock = h => String(h).padStart(2, '0') + ':00'
const iso = date => date.toISOString().slice(0, 10)
const shift = (date, days) => new Date(date.getTime() + days * 86400000)
const pretty = (date, options) => date.toLocaleDateString('ru-RU', {timeZone:'UTC', ...options})
const dateLabel = day => pretty(new Date(day), {day:'numeric', month:'long', year:'numeric'})
const seats = n => n + (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? ' места' : ' мест')
function now() {
    // Расписание ведётся по московскому времени на всех устройствах.
    const ms = new Date(Date.now() + 3 * 3600000)
    return { day: iso(ms), hour: ms.getUTCHours() }
}
function message(text, target = $('#status')) {
    target.textContent = text
}
function error(field, text) {
    const hint = field.nextElementSibling
    hint.textContent = text
    field.setAttribute('aria-invalid', String(Boolean(text)))
    if (!hint.id) hint.id = 'hint-' + field.name
    field.setAttribute('aria-describedby', hint.id)
    return !text
}
function validate(form) {
    let ok = true
    for (const field of form.querySelectorAll('input,textarea')) {
        const value = field.value.trim()
        let reason = ''
        if (!value) reason = 'Заполните поле.'
        else if (field.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) reason = 'Укажите почту в формате name@example.ru.'
        else if (field.name === 'name' && value.length < 2) reason = 'Укажите имя полностью.'
        else if (field.name === 'message' && value.length < 5) reason = 'Введите минимум 5 символов.'
        else if (field.name === 'password' && value.length < 8) reason = 'Введите не менее 8 символов.'
        else if (!field.validity.valid) reason = 'Проверьте значение.'
        if (!error(field, reason)) ok = false
    }
    if (!ok) form.querySelector('[aria-invalid=true]').focus()
    return ok
}

async function weather() {
    const output = $('#weather')
    message('Загружаем погоду…', output)
    try {
        const res = await fetch('https://api.open-meteo.com/v1/forecast?latitude=55.75&longitude=37.62&current=temperature_2m&timezone=Europe%2FMoscow', {signal: AbortSignal.timeout(8000)})
        if (!res.ok) throw Error()
        const data = (await res.json()).current
        if (!Number.isFinite(data.temperature_2m)) throw Error()
        const temperature = document.createElement('strong')
        temperature.textContent = data.temperature_2m.toLocaleString('ru-RU') + ' °C'
        output.replaceChildren(temperature, 'Москва, ' + data.time.slice(11,16))
    } catch {
        message('Не удалось получить погоду. Проверьте соединение и повторите запрос.', output)
    }
}
function contacts() {
    const form = $('#feedback')
    form.onsubmit = async event => {
        event.preventDefault()
        const note = $('#response')
        message('', note)
        if (!validate(form)) return
        const send = form.querySelector('button')
        send.disabled = true
        try {
            await api('feedback',Object.fromEntries(new FormData(form)))
            form.reset()
            message('Сообщение сохранено. Спасибо за обращение!',note)
        } catch (err) {
            message(err.message, note)
        } finally { send.disabled = false }
    }
}

function filters(rooms, render) {
    const form = $('.filters')
    const [min, equipment, order] = form.querySelectorAll('input,select')
    function apply() {
        const count = Number(min.value)
        if (!error(min, min.validity.badInput || (min.value && (!Number.isInteger(count) || count < 1 || count > 100)) ? 'Введите целое число от 1 до 100.' : '')) return
        const list = rooms.filter(r => r.capacity >= count && (!equipment.selectedIndex ||
            r.equipment.toLowerCase().split(', ').includes(equipment.value.toLowerCase())))
        if (order.selectedIndex) list.sort((a,b) => (a.capacity - b.capacity) * (order.selectedIndex === 1 ? -1 : 1))
        render(list)
        message(list.length ? 'Найдено аудиторий — ' + list.length : 'Нет подходящих аудиторий. Измените условия или сбросьте фильтры.', $('#count'))
    }
    form.oninput = apply
    form.onsubmit = event => { event.preventDefault(); apply() }
    form.onreset = () => setTimeout(apply)
    apply()
}

function calendar(load, interactive) {
    let week = 0, version = 0
    const board = $('#days')
    async function draw() {
        const request = ++version
        const today = now()
        const date = new Date(today.day)
        const weekday = date.getUTCDay() || 7
        const first = shift(date, 1 - weekday + (weekday > 5 ? 7 : 0) + week * 7)
        $('#prev').disabled = week === 0
        $('#next').disabled = week === 12
        message(pretty(first,{day:'numeric',month:'long'}) + ' — ' + dateLabel(iso(shift(first,4))), $('#range'))
        try {
            const busy = await load(iso(first))
            if (request !== version) return
            board.replaceChildren()
            for (let d=0; d<5; d++) {
                const day = shift(first, d)
                const key = iso(day)
                const row = document.createElement('section')
                row.className = 'day'
                if (key === today.day) row.classList.add('today')
                const title = document.createElement('h3')
                const list = document.createElement('ul')
                list.className = 'slots'
                let count = 0
                for (const h of hours) {
                    const past = key < today.day || (key === today.day && h <= today.hour)
                    const taken = busy.some(item => item.day === key && item.hour === h)
                    const cell = document.createElement('li')
                    const state = past ? 'Прошло' : taken ? 'Занято' : 'Свободно'
                    if (past || taken) cell.className = past ? 'past' : 'busy'
                    else count++
                    const el = document.createElement(interactive && !past && !taken ? 'a' : 'span')
                    el.textContent = clock(h)
                    el.title = state
                    el.setAttribute('aria-label', dateLabel(key) + ', ' + clock(h) + ', ' + state)
                    if (el.tagName === 'A') el.href = base + 'booking.html?room=' + roomId + '&day=' + key + '&hour=' + h
                    cell.append(el)
                    list.append(cell)
                }
                const label = pretty(day,{weekday:'long'})
                title.textContent = label[0].toUpperCase()+label.slice(1)
                const short = document.createElement('small')
                short.textContent = (key === today.day ? 'Сегодня, ' : '') + pretty(day,{day:'numeric',month:'long'})
                const total = document.createElement('span')
                total.className = 'hours'
                total.textContent = 'Свободно ' + count + ' ч'
                title.append(' ', short, total)
                row.append(title,list)
                board.append(row)
            }
        } catch (err) {
            if (request === version) message('Расписание недоступно. Обновите страницу.', board)
        }
    }
    $('#prev').onclick = () => { week--; draw() }
    $('#next').onclick = () => { week++; draw() }
    let previous = now()
    setInterval(() => {
        const current = now()
        if (previous.day !== current.day) week = 0
        previous = current
        draw()
    }, 60000)
    draw()
}
async function api(path, body) {
    let response
    try {
        response = await fetch('/api/' + path, body === undefined ? {} : {
            method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
        })
    } catch { throw Error('Нет связи с сервером. Проверьте подключение.') }
    if (!response.headers.get('content-type')?.includes('application/json')) throw Error('Для работы сайта запустите start.cmd и откройте http://localhost:3000')
    const result = await response.json()
    if (!response.ok) throw Error(result.error)
    return result
}
function escapeText(text) {
    const el = document.createElement('span')
    el.textContent = text
    return el.innerHTML
}
function photo(r) {
    return '<img class="summary-photo" src="'+base+'images/room'+r.photo+'.jpg" alt="'+r.alt+'">'
}
function renderCards(list) {
    $('.rooms').innerHTML = list.map(r => `
        <article>
            ${photo(r)}
            <div>
                <h2><a href="rooms/room${r.id}.html">Аудитория ${r.id}</a></h2>
                <p>${seats(r.capacity)}</p>
                <span>${r.type}</span>
            </div>
        </article>`).join('')
}
function availability(first) {
    return api('schedule?room='+roomId+'&from='+first)
}
async function roomPage() {
    const r = await api('rooms/'+roomId)
    $('.room-view').innerHTML = `${photo(r)}
        <section>
            <h1>Аудитория ${r.id}</h1>
            <p>${r.type} · ${seats(r.capacity)} · Корпус 1, этаж ${Math.floor(r.id/100)}</p>
            <p>${r.description}</p>
            <h2>Оборудование</h2>
            <p>${r.equipment}</p>
            <a class="schedule-link" href="#schedule">Смотреть расписание ↓</a>
        </section>`
    calendar(availability,true)
}
function auth(register=false) {
    const area = $('#account')
    area.innerHTML = `<form class="panel auth" novalidate>
        <h2>${register?'Регистрация':'Вход'}</h2>
        ${register?'<label>Фамилия и имя<input name="name" autocomplete="name" maxlength="90" required><small class="error"></small></label>':''}
        <label>Электронная почта<input type="email" name="email" maxlength="200" autocomplete="email" required><small class="error"></small></label>
        <label>Пароль<input type="password" name="password" autocomplete="${register?'new-password':'current-password'}" placeholder="Не менее 8 символов" maxlength="128" required><small class="error"></small></label>
        <p role="alert" class="error"></p>
        <button type="submit">${register?'Создать аккаунт':'Войти'}</button>
        <button type="button" class="link">${register?'Уже есть аккаунт? Войти':'Зарегистрироваться'}</button>
    </form>`
    $('.auth .link').onclick = () => auth(!register)
    $('.auth').onsubmit = async event => {
        event.preventDefault()
        const form=event.currentTarget
        if(!validate(form)) return
        const send=form.querySelector('button')
        send.disabled=true
        try {
            await api(register?'register':'login',Object.fromEntries(new FormData(form)))
            const next=params.get('next')
            if(next && /^booking\.html\?[a-z0-9=&-]+$/i.test(next)) location.replace(next)
            else location.replace('account.html')
        } catch(e) { message(e.message, $('.auth p')); send.disabled=false }
    }
}
async function profile(user) {
    if(!user) return auth()
    const rows = await api('bookings')
    const current=now()
    const future = b => b.day>current.day || b.day===current.day && b.start>current.hour
    rows.sort((a,b)=>Number(future(b))-Number(future(a)) || a.day.localeCompare(b.day) || a.start-b.start)
    const upcoming=rows.filter(future).length
    const initial=escapeText((user.name.trim()[0]||'А').toLocaleUpperCase('ru-RU'))
    $('#account').innerHTML = `
      <div class="account-dashboard">
        <section class="account-summary" aria-label="Сводка аккаунта">
          <div class="account-identity">
            <span class="account-avatar" aria-hidden="true">${initial}</span>
            <div class="account-user">
              <span class="account-label">Вы вошли как</span>
              <strong>${escapeText(user.name)}</strong>
              <span class="account-email">${escapeText(user.email)}</span>
            </div>
            <button class="link account-logout" id="logout">Выйти</button>
          </div>
          <div class="account-metric">
            <span>Всего бронирований</span>
            <strong>${rows.length}</strong>
            <small>в вашем аккаунте</small>
          </div>
          <div class="account-metric">
            <span>Предстоит</span>
            <strong>${upcoming}</strong>
            <small>будущих занятий</small>
          </div>
        </section>
        <section class="account-reservations">
          <div class="account-section-heading">
            <div><h2>Мои бронирования</h2><p>Здесь можно проверить время и отменить будущую запись.</p></div>
            ${rows.length?'<a class="account-text-link" href="catalog.html">Выбрать аудиторию <span aria-hidden="true">→</span></a>':''}
          </div>
          ${params.has('done')?'<p class="booking-confirmation" role="status">Бронирование оформлено.</p>':''}
          ${rows.length ? `<div class="account-booking-list">${rows.map(b=>`<article class="account-booking ${future(b)?'is-upcoming':'is-past'}">
            <div class="account-booking-time"><strong>${dateLabel(b.day)}</strong><span>${clock(b.start)}–${clock(b.finish)} · МСК</span></div>
            <div class="account-booking-room"><a href="rooms/room${b.room_id}.html">Аудитория ${b.room_id}</a><span>${future(b)?'Предстоит':'Завершено'}</span></div>
            ${future(b)?'<button class="link account-cancel" data-cancel="'+b.id+'">Отменить</button>':'<span class="account-past-label">Запись завершена</span>'}
          </article>`).join('')}</div>` : `<div class="account-empty">
            <span class="account-empty-mark" aria-hidden="true">+</span>
            <div><h3>Пока нет бронирований</h3><p>Откройте каталог, чтобы найти подходящую аудиторию и свободное время.</p></div>
            <a class="catalog-link" href="catalog.html">Перейти в каталог</a>
          </div>`}
        </section>
      </div>`
    $('#logout').onclick = async () => {
        try { await api('logout',{}); location.replace('index.html') } catch(e){ message(e.message) }
    }
    for(const button of document.querySelectorAll('[data-cancel]')){
        button.onclick=async ()=>{
            if(!confirm('Отменить выбранное бронирование?')) return
            try { await api('cancel',{id:Number(button.dataset.cancel)}); location.replace('account.html') }
            catch(e){message(e.message)}
        }
    }
}
async function booking(user,rooms) {
    const area=$('#booking')
    const r=rooms.find(room=>room.id===roomId)
    if(!r){
        area.innerHTML=`<section class="booking-start">
          <div class="booking-start-main">
            <span class="booking-kicker">СНАЧАЛА — АУДИТОРИЯ</span>
            <h2>Выберите помещение для бронирования</h2>
            <p>Сравните вместимость и оборудование, затем откройте расписание подходящей аудитории.</p>
            <a class="catalog-link" href="catalog.html">Перейти к аудиториям <span aria-hidden="true">→</span></a>
          </div>
          <ol class="booking-steps" aria-label="Как оформить бронирование">
            <li><span>01</span><div><strong>Выберите аудиторию</strong><small>Ориентируйтесь на вместимость и оборудование</small></div></li>
            <li><span>02</span><div><strong>Найдите свободное время</strong><small>Проверьте расписание на странице помещения</small></div></li>
            <li><span>03</span><div><strong>Подтвердите бронь</strong><small>Запись появится в личном кабинете</small></div></li>
          </ol>
        </section>`
        return
    }
    const current=now()
    let day=new Date(current.day)
    if(current.hour>=17) day=shift(day,1)
    while([0,6].includes(day.getUTCDay())) day=shift(day,1)
    const provided=params.get('day')
    area.innerHTML=`<div class="columns">
      <section class="panel">
        ${photo(r)}
        <h2><a href="rooms/room${r.id}.html">Аудитория ${r.id}</a></h2>
        <p>${r.type} · ${seats(r.capacity)}</p>
        <p id="total" class="note" role="status"></p>
        <a href="catalog.html">Выбрать другую аудиторию →</a>
      </section>
      <form class="panel" id="reservation" novalidate>
        <h2>Данные для бронирования</h2>
        ${user?'<p>'+escapeText(user.name)+'<br>'+escapeText(user.email)+'</p>':'<p>Для подтверждения войдите в аккаунт или зарегистрируйтесь.</p>'}
        <label>Дата<input type="date" name="day" min="${current.day}" max="${iso(shift(new Date(current.day),97))}" required><small class="error"></small></label>
        <div class="times">
          <label>Начало<select name="start"></select></label>
          <label>Окончание<select name="finish"></select></label>
        </div>
        <p>Время московское. Только свободные часы.</p>
        <p class="error" role="alert"></p>
        <button type="submit" disabled>${user?'Забронировать':'Войти и продолжить'}</button>
      </form>
    </div>`
    const form=$('#reservation')
    const {day:date,start,finish}=form.elements
    const send=form.querySelector('button')
    const note=form.querySelector('p.error')
    date.value=provided || iso(day)
    let available=[],version=0
    function total(){
        message(dateLabel(date.value)+' · '+clock(+start.value)+'–'+clock(+finish.value)+' МСК', $('#total'))
        send.disabled=false
    }
    function ends(){
        finish.replaceChildren()
        for(let h=+start.value;available.includes(h);h++) finish.add(new Option(clock(h+1),h+1))
        total()
    }
    async function refresh(){
        const key=date.value
        const turn=++version
        send.disabled=true
        start.replaceChildren()
        finish.replaceChildren()
        message('',note)
        message('', $('#total'))
        if(!error(date,!date.validity.valid?'Выберите дату в пределах ближайших 14 недель.':[0,6].includes(new Date(key).getUTCDay())?'По выходным аудитории закрыты.':'')) return
        try{
            const busy=await availability(key)
            if(turn!==version) return
            const time=now()
            available=hours.filter(h=>(key>time.day || key===time.day && h>time.hour) && !busy.some(b=>b.day===key && b.hour===h))
            if(!available.length) return message('Нет свободных часов. Выберите другой день.',note)
            for(const h of available) start.add(new Option(clock(h),h))
            const requested=Number(params.get('hour'))
            if(key===provided && requested){
                if(available.includes(requested)) start.value=requested
                else message('Выбранный час уже недоступен. Проверьте новое время.',note)
            }
            ends()
            if(key===provided && [...finish.options].some(o=>o.value===params.get('finish'))) {
                finish.value=params.get('finish')
                total()
            }
        } catch(e){message(e.message,note)}
    }
    date.onchange=refresh
    start.onchange=ends
    finish.onchange=total
    form.onsubmit=async event=>{
        event.preventDefault()
        if(send.disabled || !date.validity.valid) return
        if(!user){
            const next='booking.html?room='+roomId+'&day='+date.value+'&hour='+start.value+'&finish='+finish.value
            location.href='account.html?next='+encodeURIComponent(next)
            return
        }
        send.disabled=true
        try{
            await api('bookings',{room:roomId,day:date.value,start:+start.value,finish:+finish.value})
            location.replace('account.html?done=1')
        }catch(e){await refresh(); message(e.message,note)}
    }
    await refresh()
}
async function init(){
    if($('#weather')) {
        weather()
        $('#refresh').onclick = weather
    }
    if($('#feedback')) contacts()
    const [rooms,user]=await Promise.all([api('rooms'),api('me')])
    $('#accountLink').textContent=user?'Кабинет':'Войти'
    for(const room of rooms){
        const link=document.createElement('a')
        link.href=base+'rooms/room'+room.id+'.html'
        link.textContent=room.id
        link.setAttribute('aria-label','Аудитория '+room.id)
        if(room.id===roomId) link.setAttribute('aria-current','page')
        $('.room-menu').append(link)
    }
    if($('.filters')) filters(rooms,renderCards)
    else if($('.rooms')) renderCards(rooms.filter(r=>[101,102,103,104,201,202].includes(r.id)))
    if($('.room-view')) await roomPage()
    if($('#account')) await profile(user)
    if($('#booking')) await booking(user,rooms)
}
init().catch(err=>message(err.message))
window.addEventListener('pageshow', event=>{if(event.persisted) location.reload()})



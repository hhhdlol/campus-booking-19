'use strict'
const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const {promisify} = require('node:util')
const {DatabaseSync} = require('node:sqlite')
const scrypt = promisify(crypto.scrypt)
const config = process.env
const file = path.resolve(__dirname, config.DB_PATH || 'data/booking.sqlite')
fs.mkdirSync(path.dirname(file), {recursive:true})
const db = new DatabaseSync(file)
db.exec(`
PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY, type TEXT NOT NULL, capacity INTEGER NOT NULL,
    equipment TEXT NOT NULL, description TEXT NOT NULL, photo INTEGER NOT NULL, alt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    room_id INTEGER NOT NULL REFERENCES rooms(id), day TEXT NOT NULL,
    start INTEGER NOT NULL, finish INTEGER NOT NULL,
    CHECK(start>=9 AND finish<=18 AND start<finish)
);
CREATE INDEX IF NOT EXISTS booking_times ON bookings(room_id, day);
CREATE TRIGGER IF NOT EXISTS no_overlap BEFORE INSERT ON bookings
WHEN EXISTS(SELECT 1 FROM bookings WHERE room_id=NEW.room_id AND day=NEW.day
    AND start<NEW.finish AND finish>NEW.start)
BEGIN SELECT RAISE(ABORT,'overlap'); END;
CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
    message TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP
);`)
const run = (sql,...args) => db.prepare(sql).run(...args)
const get = (sql,...args) => db.prepare(sql).get(...args)
const all = (sql,...args) => db.prepare(sql).all(...args)
for (const r of require('./rooms.json')) {
    run('INSERT OR IGNORE INTO rooms VALUES(?,?,?,?,?,?,?)',r.id,r.type,r.capacity,r.equipment,r.description,r.photo,r.alt)
}
const random = () => crypto.randomBytes(32).toString('hex')
const digest = value => crypto.createHash('sha256').update(value).digest('hex')
async function makeHash(password, salt=random()) {
    const key = await scrypt(password,salt,64,{N:32768,r:8,p:3,maxmem:64*1024*1024})
    return salt + ':' + key.toString('hex')
}
function check(condition, message, code=400) {
    if (!condition) throw Object.assign(new Error(message), {codeHttp:code})
}
function json(res,data,status=200) {
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
    res.end(JSON.stringify(data))
}
function dateKey(date) { return date.toISOString().slice(0,10) }
function validDay(day) {
    const date = new Date(day)
    return typeof day==='string' && /^\d{4}-\d\d-\d\d$/.test(day) && !isNaN(date) && dateKey(date)===day
}
function future(day,hour) {
    return Date.parse(day+'T'+String(hour).padStart(2,'0')+':00:00+03:00') > Date.now()
}
function cookie(res,value,life) {
    const secure = config.RENDER || config.COOKIE_SECURE==='1' ? '; Secure' : ''
    res.setHeader('Set-Cookie','session='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+life+secure)
}
const clean = v => typeof v==='string' ? v.trim() : ''
const attempts = new Map()
function limit(req) {
    const ip = config.RENDER ? req.headers['x-forwarded-for']?.split(',').at(-1).trim() : req.socket.remoteAddress
    let record = attempts.get(ip)
    if (!record || record.end<Date.now()) record={n:0,end:Date.now()+60000}
    attempts.set(ip, record)
    check(++record.n<=40,'Слишком много запросов. Повторите через минуту.',429)
}
async function body(req) {
    check(req.headers['content-type']?.split(';')[0]==='application/json','Ожидается JSON.',415)
    check(!req.headers.origin || new URL(req.headers.origin).host===req.headers.host,'Источник не разрешён.',403)
    limit(req)
    let text=''
    req.setEncoding('utf8')
    for await(const part of req) {
        text+=part
        check(text.length<=8000,'Слишком длинное сообщение.',413)
    }
    try {
        const obj=JSON.parse(text)
        if(obj && typeof obj==='object') return obj
    } catch {}
    check(false,'Не удалось прочитать данные.')
}
async function api(req,res,url) {
    const route=url.pathname.slice(5)
    const token=digest(req.headers.cookie?.match(/(?:^|; *)session=([a-f0-9]{64})/)?.[1] || '')
    const user=get('SELECT id,name,email FROM users JOIN sessions ON users.id=sessions.user_id WHERE token=? AND expires>?',token,Date.now())
    const query=url.searchParams
    if(req.method==='GET'){
        if(route==='health') return json(res,{ok:true})
        if(route==='me') return json(res,user || null)
        if(route==='rooms') return json(res,all('SELECT * FROM rooms ORDER BY id'))
        if(/^rooms\/\d+$/.test(route)){
            const room=get('SELECT * FROM rooms WHERE id=?',Number(route.slice(6)))
            check(room,'Аудитория не найдена.',404)
            return json(res,room)
        }
        if(route==='schedule'){
            const room=Number(query.get('room')), from=query.get('from')
            check(validDay(from)&&get('SELECT id FROM rooms WHERE id=?',room),'Проверьте дату и номер аудитории.')
            const rows=all("SELECT day,start,finish FROM bookings WHERE room_id=? AND day>=? AND day<date(?, '+7 days')",room,from,from)
            const slots=[]
            for(const r of rows) for(let h=r.start;h<r.finish;h++) slots.push({day:r.day,hour:h})
            return json(res,slots)
        }
        if(route==='bookings'){
            check(user,'Войдите в аккаунт.',401)
            return json(res,all('SELECT id,room_id,day,start,finish FROM bookings WHERE user_id=? ORDER BY day DESC,start DESC',user.id))
        }
    }
    check(req.method==='POST','Нет такого маршрута.',404)
    const input=await body(req)
    const name=clean(input.name), email=clean(input.email).toLowerCase()
    const password=typeof input.password==='string'?input.password:''
    if(['register','login','feedback'].includes(route)){
        check(email.length<=200 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'Проверьте почту.')
        if(route!=='login') check(name.length>=2&&name.length<=90,'Имя должно содержать от 2 до 90 символов.')
    }
    if(route==='feedback'){
        const message=clean(input.message)
        check(message.length>=5&&message.length<=1500,'Допустимо от 5 до 1500 символов.')
        run('INSERT INTO feedback(name,email,message) VALUES (?,?,?)',name,email,message)
        return json(res,{ok:true},201)
    }
    if(route==='register'||route==='login'){
        check(password.length>=8&&password.length<=128,'Пароль должен содержать от 8 до 128 символов.')
        let account=get('SELECT * FROM users WHERE email=?',email)
        if(route==='register'){
            const hash=await makeHash(password)
            const result=run('INSERT OR IGNORE INTO users(name,email,password_hash) VALUES(?,?,?)',name,email,hash)
            check(result.changes,'Эта почта уже зарегистрирована.',409)
            account={id:result.lastInsertRowid,name,email}
        }else{
            const candidate=await makeHash(password,account?.password_hash.split(':')[0])
            check(account && crypto.timingSafeEqual(Buffer.from(account.password_hash),Buffer.from(candidate)),'Проверьте почту и пароль.',401)
        }
        const id=random()
        run('DELETE FROM sessions WHERE token=? OR expires<=?',token,Date.now())
        run('INSERT INTO sessions VALUES(?,?,?)',digest(id),account.id,Date.now()+86400000)
        cookie(res,id,86400)
        return json(res,{id:account.id,name:account.name,email})
    }
    if(route==='logout'){
        run('DELETE FROM sessions WHERE token=?',token)
        cookie(res,'',0)
        return json(res,{ok:true})
    }
    check(user,'Сначала войдите в аккаунт.',401)
    if(route==='bookings'){
        const {room,day,start,finish}=input
        check(Number.isInteger(room)&&get('SELECT id FROM rooms WHERE id=?',room),'Укажите аудиторию.')
        check(validDay(day)&&![0,6].includes(new Date(day).getUTCDay()),'Выберите рабочий день.')
        check(Number.isInteger(start)&&Number.isInteger(finish)&&start>=9&&finish<=18&&start<finish,'Проверьте часы бронирования.')
        check(future(day,start),'Это время уже прошло.')
        check(Date.parse(day)<=Date.now()+98*86400000,'Выберите дату в ближайшие 14 недель.')
        try{
            const result=run('INSERT INTO bookings(user_id,room_id,day,start,finish) VALUES(?,?,?,?,?)',user.id,room,day,start,finish)
            return json(res,{id:result.lastInsertRowid},201)
        }catch(e){
            if(e.message.includes('overlap')) check(false,'Время уже занято. Выберите другой интервал.',409)
            throw e
        }
    }
    if(route==='cancel'){
        check(Number.isInteger(input.id),'Проверьте номер брони.')
        const b=get('SELECT * FROM bookings WHERE id=? AND user_id=?',input.id,user.id)
        check(b,'Бронирование не найдено.',404)
        check(future(b.day,b.start),'Нельзя отменить прошедшую бронь.')
        run('DELETE FROM bookings WHERE id=? AND user_id=?',input.id,user.id)
        return json(res,{ok:true})
    }
    check(false,'Нет такого маршрута.',404)
}
const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',jpg:'image/jpeg',svg:'image/svg+xml',md:'text/plain; charset=utf-8'}
const server=http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self' https://api.open-meteo.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
    try{
        const url=new URL(req.url,'http://localhost')
        if(url.pathname.startsWith('/api/')) return await api(req,res,url)
        const f=url.pathname==='/'?'index.html':url.pathname.slice(1)
        const allowed=/^(index|catalog|booking|contacts|account)\.html$|^rooms\/room\d+\.html$|^images\/(room\d+\.jpg|logo\.svg|credits\.md)$|^(app\.js|style\.css)$/
        const filename=path.join(__dirname,f)
        if(!allowed.test(f)||!fs.existsSync(filename)){
            res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'})
            return res.end('Страница не найдена')
        }
        res.writeHead(200,{'Content-Type':types[f.split('.').pop()],'Cache-Control':'no-cache'})
        fs.createReadStream(filename).pipe(res)
    }catch(e){
        if(!e.codeHttp) console.error(e.message)
        json(res,{error:e.codeHttp?e.message:'Не удалось обработать запрос.'},e.codeHttp||500)
    }
})
async function start(){
    if(config.DEMO_PASSWORD && config.DEMO_PASSWORD.length>=8){
        const hash=await makeHash(config.DEMO_PASSWORD)
        run('INSERT OR IGNORE INTO users(name,email,password_hash) VALUES(?,?,?)','Демо',config.DEMO_EMAIL||'demo@example.com',hash)
    }
    server.listen(Number(config.PORT||3000),config.HOST||'127.0.0.1',()=>console.log('Booking ready: '+server.address().port))
}
start()

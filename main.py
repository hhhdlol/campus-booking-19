import hashlib
import hmac
import json
import os
import re
from random import Random
import secrets
import sqlite3
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager, closing
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse

ROOT = Path(__file__).resolve().parent
DATABASE = ROOT / os.getenv("DB_PATH", "data/booking.sqlite")
MOSCOW = timezone(timedelta(hours=3))


def connect():
    db = sqlite3.connect(DATABASE, timeout=5, isolation_level=None, check_same_thread=False)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def connection():
    with closing(connect()) as db:
        yield db


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(32)
    key = hashlib.scrypt(password.encode(), salt=salt.encode(), n=32768, r=8,
                         p=3, dklen=64, maxmem=64*1024*1024)
    return salt + ":" + key.hex()


@asynccontextmanager
async def lifespan(app):
    DATABASE.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect()) as db:
        db.executescript((ROOT / "schema.sql").read_text(encoding="utf-8"))
        rooms = json.loads((ROOT / "rooms.json").read_text(encoding="utf-8"))
        db.executemany("INSERT OR IGNORE INTO rooms VALUES (:id,:type,:capacity,:equipment,:description,:photo,:alt)", rooms)
        password = os.getenv("DEMO_PASSWORD", "")
        if len(password) >= 8:
            db.execute("INSERT OR IGNORE INTO users(name,email,password_hash) VALUES(?,?,?)",
                       ("Демо", os.getenv("DEMO_EMAIL", "demo@example.com").lower(), password_hash(password)))
    yield


app = FastAPI(lifespan=lifespan)
attempts = defaultdict(deque)


@app.exception_handler(HTTPException)
async def error_response(request, error):
    return JSONResponse({"error": error.detail}, status_code=error.status_code)


def require(condition, message, status=400):
    if not condition:
        raise HTTPException(status, message)


async def fields(request: Request):
    require(request.headers.get("content-type","").split(";")[0] == "application/json", "Ожидается JSON.", 415)
    origin = request.headers.get("origin")
    require(not origin or urlsplit(origin).netloc == request.headers.get("host"), "Источник не разрешён.", 403)
    ip = request.client.host if request.client else ""
    if os.getenv("RENDER"):
        ip = request.headers.get("x-forwarded-for", ip).split(",")[-1].strip()
    times = attempts[ip]
    now = time.monotonic()
    while times and times[0] <= now - 60:
        times.popleft()
    require(len(times) < 40, "Слишком много запросов. Повторите через минуту.", 429)
    times.append(now)
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        require(len(raw) <= 8000, "Слишком длинное сообщение.", 413)
    try:
        value = json.loads(raw)
    except (ValueError, UnicodeError):
        raise HTTPException(400, "Не удалось прочитать данные.")
    require(isinstance(value, dict), "Ожидается объект JSON.")
    return value


@app.middleware("http")
async def headers(request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-store" if request.url.path.startswith("/api/") else "no-cache"
    response.headers["Content-Security-Policy"] = "default-src 'self'; connect-src 'self' https://api.open-meteo.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    if request.url.path in ("/docs", "/redoc", "/docs/oauth2-redirect"):
        del response.headers["Content-Security-Policy"]
    return response


def clean(data, key):
    value = data.get(key)
    return value.strip() if isinstance(value, str) else ""


def email_field(data):
    email = clean(data, "email").lower()
    require(len(email) <= 200 and re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email), "Проверьте почту.")
    return email


def name_field(data):
    name = clean(data, "name")
    require(2 <= len(name) <= 90, "Имя должно содержать от 2 до 90 символов.")
    return name


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def current_user(request: Request, db=Depends(connection)):
    row = db.execute("SELECT id,name,email FROM users JOIN sessions ON users.id=sessions.user_id WHERE token=? AND expires>?",
                     (token_hash(request.cookies.get("session","")), int(time.time()*1000))).fetchone()
    return dict(row) if row else None


def signed_in(user=Depends(current_user)):
    require(user, "Сначала войдите в аккаунт.", 401)
    return user


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/me")
def profile(user=Depends(current_user)):
    return user


@app.get("/api/rooms")
def rooms(db=Depends(connection)):
    return [dict(row) for row in db.execute("SELECT * FROM rooms ORDER BY id")]


@app.get("/api/rooms/{room_id}")
def room(room_id: int, db=Depends(connection)):
    row = db.execute("SELECT * FROM rooms WHERE id=?", (room_id,)).fetchone()
    require(row, "Аудитория не найдена.", 404)
    return dict(row)


def class_hours(room: int, day: date) -> list[int]:
    # Условное расписание стабильно для каждой пары «аудитория и неделя».
    weekday = day.weekday()
    if weekday >= 5:
        return []
    monday = day - timedelta(days=weekday)
    weekly = Random(f"{room}:{monday.isoformat()}")
    windows = [(day_index, first, last) for day_index in range(5)
               for first, last in ((9, 13), (14, 18))]
    selected = weekly.sample(windows, weekly.randint(3, 7))
    durations = [1, 2, 3] + [weekly.randint(1, 3) for _ in selected[3:]]
    weekly.shuffle(durations)
    hours = []
    for (day_index, first, last), duration in zip(selected, durations):
        start = weekly.randint(first, last - duration)
        if day_index == weekday:
            hours.extend(range(start, start + duration))
    return hours


@app.get("/api/schedule")
def schedule(room: int, first: date = Query(alias="from"), db=Depends(connection)):
    require(db.execute("SELECT id FROM rooms WHERE id=?", (room,)).fetchone(), "Проверьте номер аудитории.")
    rows = db.execute("SELECT day,start,finish FROM bookings WHERE room_id=? AND day>=? AND day<?",
                      (room, first.isoformat(), (first+timedelta(days=7)).isoformat()))
    busy = {(day, hour) for day, start, finish in rows for hour in range(start, finish)}
    for offset in range(7):
        day = first + timedelta(days=offset)
        busy.update((day.isoformat(), hour) for hour in class_hours(room, day))
    return [{"day": day, "hour": hour} for day, hour in sorted(busy)]


@app.post("/api/feedback", status_code=201)
def feedback(data=Depends(fields), db=Depends(connection)):
    message = clean(data, "message")
    require(5 <= len(message) <= 1500, "Допустимо от 5 до 1500 символов.")
    db.execute("INSERT INTO feedback(name,email,message) VALUES (?,?,?)", (name_field(data), email_field(data), message))
    return {"ok": True}


@app.post("/api/register")
@app.post("/api/login")
def authenticate(request: Request, response: Response, data=Depends(fields), db=Depends(connection)):
    email = email_field(data)
    password = data.get("password")
    require(isinstance(password,str) and 8 <= len(password) <= 128, "Пароль должен содержать от 8 до 128 символов.")
    if request.url.path.endswith("/register"):
        try:
            db.execute("INSERT INTO users(name,email,password_hash) VALUES(?,?,?)", (name_field(data),email,password_hash(password)))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Эта почта уже зарегистрирована.")
    account = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    if request.url.path.endswith("/login"):
        hashed = password_hash(password, account["password_hash"].split(":")[0] if account else None)
        require(account and hmac.compare_digest(account["password_hash"],hashed), "Проверьте почту и пароль.", 401)
    token = secrets.token_hex(32)
    now = int(time.time()*1000)
    db.execute("DELETE FROM sessions WHERE token=? OR expires<=?", (token_hash(request.cookies.get("session","")),now))
    db.execute("INSERT INTO sessions VALUES(?,?,?)", (token_hash(token),account["id"],now+86400000))
    response.set_cookie("session",token,max_age=86400,httponly=True,samesite="lax",secure=bool(os.getenv("RENDER")) or os.getenv("COOKIE_SECURE")=="1")
    return {key: account[key] for key in ("id","name","email")}


@app.post("/api/logout")
def logout(request: Request, response: Response, data=Depends(fields), db=Depends(connection)):
    db.execute("DELETE FROM sessions WHERE token=?", (token_hash(request.cookies.get("session","")),))
    response.delete_cookie("session")
    return {"ok": True}


@app.get("/api/bookings")
def bookings(user=Depends(signed_in), db=Depends(connection)):
    rows = db.execute("SELECT id,room_id,day,start,finish FROM bookings WHERE user_id=? ORDER BY day DESC,start DESC", (user["id"],))
    return [dict(row) for row in rows]


def future(day, hour):
    return datetime.fromisoformat(day).replace(hour=hour,tzinfo=MOSCOW) > datetime.now(MOSCOW)


@app.post("/api/bookings", status_code=201)
def book(data=Depends(fields), user=Depends(signed_in), db=Depends(connection)):
    room, start, finish = (data.get(key) for key in ("room","start","finish"))
    require(type(room) is int and db.execute("SELECT id FROM rooms WHERE id=?",(room,)).fetchone(),"Укажите аудиторию.")
    day = clean(data,"day")
    try:
        chosen = date.fromisoformat(day)
    except ValueError:
        raise HTTPException(400,"Проверьте дату.")
    require(chosen.isoformat()==day and chosen.weekday()<5, "Выберите рабочий день.")
    require(type(start) is int and type(finish) is int and 9<=start<finish<=18,"Проверьте часы бронирования.")
    require(future(day,start),"Это время уже прошло.")
    require(chosen <= datetime.now(MOSCOW).date()+timedelta(weeks=14),"Выберите дату в ближайшие 14 недель.")
    require(not any(start <= hour < finish for hour in class_hours(room, chosen)),
            "В это время в аудитории идут занятия. Выберите другой интервал.", 409)
    try:
        cursor = db.execute("INSERT INTO bookings(user_id,room_id,day,start,finish) VALUES(?,?,?,?,?)",(user["id"],room,day,start,finish))
    except sqlite3.IntegrityError as exc:
        if str(exc) == "overlap":
            raise HTTPException(409,"Время уже занято. Выберите другой интервал.")
        raise
    return {"id": cursor.lastrowid}


@app.post("/api/cancel")
def cancel(data=Depends(fields), user=Depends(signed_in), db=Depends(connection)):
    booking = data.get("id")
    require(type(booking) is int,"Проверьте номер брони.")
    row = db.execute("SELECT day,start FROM bookings WHERE id=? AND user_id=?",(booking,user["id"])).fetchone()
    require(row,"Бронирование не найдено.",404)
    require(future(*row),"Нельзя отменить прошедшую бронь.")
    db.execute("DELETE FROM bookings WHERE id=? AND user_id=?",(booking,user["id"]))
    return {"ok": True}


@app.get("/{path:path}", include_in_schema=False)
def page(path: str):
    path = path or "index.html"
    allowed = r"(?:index|catalog|booking|contacts|account)\.html|rooms/room\d+\.html|images/(?:room\d+\.jpg|logo\.svg|credits\.md)|app\.js|style\.css"
    require(re.fullmatch(allowed,path) and (ROOT/path).is_file(),"Страница не найдена.",404)
    return FileResponse(ROOT/path)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app,host=os.getenv("HOST","127.0.0.1"),port=int(os.getenv("PORT","3000")))



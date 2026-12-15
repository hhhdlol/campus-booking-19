FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOST=0.0.0.0 PORT=10000 DB_PATH=/app/data/booking.sqlite
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --system booking && mkdir data && chown booking data
COPY main.py schema.sql rooms.json app.js style.css *.html ./
COPY rooms/ ./rooms/
COPY images/ ./images/
USER booking
EXPOSE 10000
CMD ["python", "main.py"]

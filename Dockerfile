FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=10000 DB_PATH=/app/data/booking.sqlite
RUN mkdir -p /app/data && chown node:node /app/data
COPY package.json server.js test.js rooms.json app.js style.css *.html ./
COPY rooms/ ./rooms/
COPY images/ ./images/
USER node
RUN node test.js
EXPOSE 10000
CMD ["node", "server.js"]

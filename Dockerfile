FROM node:24-slim
WORKDIR /app
COPY . .
# compress the 8 MB game page once at BUILD time so a cold-started instance can serve it instantly (see precompress.js)
RUN node precompress.js
ENV NODE_ENV=production
CMD ["node", "server.js"]

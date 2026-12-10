FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
COPY client/package*.json ./client/

RUN npm ci --omit=dev && npm ci --prefix client

COPY api ./api
COPY server ./server
COPY client ./client

RUN npm run build --prefix client && rm -rf client/node_modules

ENV NODE_ENV=production
ENV PORT=3001
ENV SERVE_CLIENT_DIST=true

EXPOSE 3001

CMD ["node", "server/src/server.js"]

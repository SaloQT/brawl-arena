FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 8787
CMD ["node", "server/index.js", "--host", "0.0.0.0", "--port", "8787"]

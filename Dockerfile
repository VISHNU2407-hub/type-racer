FROM node:20-alpine

WORKDIR /app

COPY package.json ./
COPY server/package*.json ./server/
COPY client/package*.json ./client/

RUN npm run install:all

COPY . .

RUN npm --prefix client run build

ENV NODE_ENV=production
EXPOSE 3001

CMD ["npm", "start"]

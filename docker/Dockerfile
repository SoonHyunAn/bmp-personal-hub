# BMP — 컨테이너 실행용(선택). PC 지킴이·와이파이·시작 프로그램처럼 Windows 에 붙는 기능은 컨테이너 안에서 동작하지 않는다.
FROM node:24-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY app/server/package.json app/server/
COPY app/web/package.json app/web/
RUN npm ci
COPY app app
RUN npm run build -w app/web && npm run build -w app/server

FROM node:24-slim
ENV NODE_ENV=production \
    BMP_HOST=0.0.0.0 \
    BMP_PORT=4800 \
    BMP_DATA_DIR=/data \
    BMP_WEB_DIST=/app/app/web/dist \
    BMP_IN_CONTAINER=1
WORKDIR /app
COPY package.json package-lock.json ./
COPY app/server/package.json app/server/
COPY app/web/package.json app/web/
RUN npm ci --omit=dev -w app/server && npm cache clean --force
COPY --from=build /src/app/server/dist app/server/dist
COPY --from=build /src/app/web/dist app/web/dist
EXPOSE 4800
VOLUME ["/data"]
CMD ["node", "app/server/dist/index.js"]
